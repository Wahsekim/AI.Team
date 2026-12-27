#!/usr/bin/env node
// Opens and closes an entry of agents/lifecycle.md for attended work: a dispatch or a review outside a batch.
// open --instance <root> --role <role id> --name "<display name>" --brief "<scope>" --method <method id|none> --estimate <tokens> --sub-decisions <n>
//      [--ticket <id>] [--review "<run or period id> <reviewer> attempt <n>"] [--model <model>] [--reasoning <level>] [--spawned-by <name>]
//   Appends the entry the counter numbers, Status spawned, and advances the counter. Refused while an open batch holds that number.
// close --instance <root> --entry <NNN> --status <completed|failed|aborted> --tokens <harness-measured> --outcome "<one line>" --progress <yes|no>
//      [--handoff "<role> needs <thing> for <ticket>" ...] [--pm-overhead <tokens>] [--notes "<text>"]
//      [--adoption '{"finding":"F-001","change":"<what, where>","signal":"<signal id>"}' ... | --no-adoption "<reason>"]
//   Fills the close fields of that entry only, still spawned or running, with the variance from its estimate. The header is not touched.
//   The entry of an internal reviewer's call in a batch is closed by rw-batch.mjs finish --review; when that could not, it prints this command.
//   A Coach entry needs --adoption or --no-adoption; the kit writes each adoption to findings.json (docs/findings.md).
// external --instance <root> --review "<run id> <reviewer> attempt <n>"
//   For a call the external reviewer answered: writes its entry opened and closed, from the records of the batch, open or archived, or closes
//   the one the PM opened. rw-batch.mjs review-brief does this itself; run it when that said the entry was not written, or for an older
//   call. Run again it writes nothing. open and close refuse such a call.
// Prints the entry's number and fields as JSON. Exit 0 done, 2 refused (nothing written, also while another writer keeps the ledger's lock), 1 usage.
import { resolve } from 'node:path';
import { openEntry, closeEntry, writeExternalEntry } from '../src/router-worker/lifecycle-entry.mjs';
import { underLedger } from '../src/router-worker/ledger-lock.mjs';
import { Refusal } from '../src/router-worker/batch-record.mjs';

const FLAGS = {
  open: { '--instance': 'instanceRoot', '--role': 'role', '--name': 'name', '--brief': 'brief', '--method': 'method', '--estimate': 'estimate', '--sub-decisions': 'subDecisions',
    '--ticket': 'ticket', '--review': 'review', '--model': 'model', '--reasoning': 'reasoning', '--spawned-by': 'spawnedBy' },
  close: { '--instance': 'instanceRoot', '--entry': 'entry', '--status': 'status', '--tokens': 'tokens', '--outcome': 'outcome', '--progress': 'progress',
    '--handoff': 'handoffs', '--pm-overhead': 'pmOverhead', '--notes': 'notes', '--adoption': 'adoptions', '--no-adoption': 'noAdoption' },
  external: { '--instance': 'instanceRoot', '--review': 'review' } };
const REQUIRED = { open: ['--instance', '--role', '--name', '--brief', '--method', '--estimate', '--sub-decisions'], close: ['--instance', '--entry', '--status', '--tokens', '--outcome', '--progress'], external: ['--instance', '--review'] };
const USAGE = `usage: node scripts/lifecycle-entry.mjs open ${REQUIRED.open.map(flag => `${flag} <value>`).join(' ')} [--ticket] [--review] [--model] [--reasoning] [--spawned-by]
       node scripts/lifecycle-entry.mjs close ${REQUIRED.close.map(flag => `${flag} <value>`).join(' ')} [--handoff ...] [--pm-overhead] [--notes] [--adoption ... | --no-adoption "<reason>"]
       node scripts/lifecycle-entry.mjs external ${REQUIRED.external.map(flag => `${flag} <value>`).join(' ')}`;
const usage = reason => { console.error(`${reason}\n${USAGE}`); process.exit(1); };

const [command, ...argv] = process.argv.slice(2), flags = FLAGS[command];
if (!flags) usage(`The command is open, close or external, not ${command ?? 'missing'}`);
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
const instanceRoot = resolve(options.instanceRoot);
let done;
try { done = underLedger(instanceRoot, () => ({ open: openEntry, close: closeEntry, external: writeExternalEntry })[command]({ ...options, instanceRoot })); }
catch (error) { if (!(error instanceof Refusal)) throw error; done = { errors: [{ code: 'LIFECYCLE_REFUSED', field: 'lifecycle', reason: `${error.message}. Nothing was written` }] }; }
if (done.errors) { console.error(JSON.stringify(done)); process.exitCode = 2; } else process.stdout.write(`${JSON.stringify(done, null, 2)}\n`);
