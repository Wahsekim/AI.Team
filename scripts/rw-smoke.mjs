#!/usr/bin/env node
// The live smoke batch of a Router/Worker team (docs/design/router-worker/smoke.md).
// plan --instance <instance-root> [--command "<cmd>"] [--method <id|none>] [--sensitive <path> ...]
//   Writes SMOKE-BATCH.json in the instance root, one ticket, and prints the steps, in which every reviewer reviews it.
// verify --instance <instance-root> [--run <run id>]
//   Judges the newest archived SMOKE- batch (or --run), writes smoke/<run id>.json and prints the sanitized evidence,
//   which holds no path, name or product text and can be appended to the kit's config/router-worker/smoke-evidence.json.
// Exit 0 done (verify: every check passed), 2 refused or a check failed, 1 usage. No model, no network.
import { resolve } from 'node:path';
import { planSmoke } from '../src/router-worker/smoke-plan.mjs';
import { verifySmoke } from '../src/router-worker/smoke-verify.mjs';

const USAGE = 'usage:node scripts/rw-smoke.mjs plan --instance <instance-root> [--command "<cmd>"] [--method <id|none>] [--sensitive <path> ...]\n       node scripts/rw-smoke.mjs verify --instance <instance-root> [--run <run id>]';
const [command, ...argv] = process.argv.slice(2), known = { plan: ['--instance', '--command', '--method', '--sensitive'], verify: ['--instance', '--run'] }[command], options = { '--sensitive': [] };
const usage = () => { console.error(USAGE); process.exit(1); };
if (!known) usage();
for (let i = 0; i < argv.length; i += 2) {
  if (!known.includes(argv[i]) || argv[i + 1] === undefined || (argv[i] !== '--sensitive' && options[argv[i]] !== undefined)) usage();
  if (argv[i] === '--sensitive') options['--sensitive'].push(argv[i + 1]); else options[argv[i]] = argv[i + 1];
}
if (!options['--instance']) usage();
const instance = resolve(options['--instance']);
const done = command === 'plan' ? planSmoke({ instance, command: options['--command'], method: options['--method'], sensitive: options['--sensitive'] }) : verifySmoke({ instance, runId: options['--run'] });
if (done.errors) { console.error(JSON.stringify(done)); process.exit(2); }
if (command === 'plan') process.stdout.write(JSON.stringify(done, null, 2) + '\n');
else {
  for (const { name, pass, reason } of done.record.checks) console.error(`${pass ? 'PASS' : 'FAIL'} - ${name}: ${reason}`);
  console.error(`Full record: ${done.file}`);
  process.stdout.write(JSON.stringify(done.evidence, null, 2) + '\n');
  if (!done.record.passed) process.exitCode = 2;
}
