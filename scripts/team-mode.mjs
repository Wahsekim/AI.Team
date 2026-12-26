import { readFileSync, statSync, writeSync, readSync, openSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseJSON } from '../src/loop/contracts.mjs';
import { draftTeam, writeDraft, verifyDraft } from '../src/router-worker/draft.mjs';
import { stageTeam } from '../src/router-worker/stage.mjs';

import { proposeSwitch, switchMode, recoverSwitch, proposeLimits, changeLimits, recordedProduct } from '../src/router-worker/switch.mjs';
import { draftRequest } from '../src/router-worker/request.mjs';
import { proposeAcknowledge, acknowledgeEscalation } from '../src/router-worker/escalations.mjs';
import { proposeSetup, confirmSetup } from '../src/router-worker/setup.mjs';
import { proposeRearm, rearmBoundary } from '../src/router-worker/rearm.mjs';
import { installSetting } from '../src/router-worker/external-setting.mjs';

// Written synchronously: process.exit would cut a pending pipe write short.
const finish = (result, done) => {
  if (result.errors) { writeSync(2, JSON.stringify(result) + '\n'); process.exit(2); }
  writeSync(1, JSON.stringify(result, null, 2) + '\n'); process.exit(done ? 0 : 2);
};
// A proposal is confirmed by a person: its code is typed at an interactive terminal. Anywhere else nothing changes.
function typedAtTerminal(proposal, what) {
  writeSync(1, JSON.stringify(proposal, null, 2) + '\n');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    writeSync(2, 'Nothing was changed. This is confirmed by a person: run this command in an interactive terminal and type the code it asks for.\n');
    process.exit(2);
  }
  const code = proposal.digest.slice(-8), typed = Buffer.alloc(256);
  writeSync(1, `\nType ${code} to ${what}; anything else cancels: `);
  let answer = '';
  // Node's own stdin does not block on a terminal; the terminal is opened for the one line.
  try { answer = typed.subarray(0, readSync(openSync('/dev/tty', 'r'), typed)).toString('utf8').trim(); } catch { /* no answer */ }
  if (answer !== code) { writeSync(2, 'Cancelled; nothing was changed.\n'); process.exit(2); }
}
const flags = (rest, allowed, bare = []) => {
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i], value = bare.includes(name) ? true : rest[++i];
    if (![...allowed, ...bare].includes(name) || Object.hasOwn(options, name) || !value || (value !== true && value.startsWith('--'))) return null;
    options[name] = value;
  }
  return options;
};
const USAGE = {
  request: 'request --instance <instance-root> [--model <roster model id>] [--ui]',
  limits: 'limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: only the limits to change, e.g. {"outputAllowanceBySize": {"L": 130000}} or {"allowedCommands": [...the whole list]})',
  acknowledge: 'acknowledge <escalation id> --instance <instance-root>   (the open escalations are in reviews/escalations.jsonl)',
  setup: 'setup <SETUP.json> --instance <instance-root>   (SETUP.json: {"commands": [...every setup command of the next batch]}; confirmed for that batch only)',
  boundary: 'boundary --instance <instance-root>   (rebuilds the write boundary of a live Router/Worker team when it is missing or was changed; confirmed like a switch)',
  switch: 'switch <specialist|router-worker|rw> [REQUEST.json] [--instance <instance-root>] [--product-root <product-root>]   (run from the instance root; REQUEST.json defaults to {}: {"spec"?: {...}, "limits"?: {...}}; confirmed by typing a code at an interactive terminal)',
  recover: 'switch recover [--instance <instance-root>]   (rolls back an interrupted switch)',
  install: 'install REQUEST.json [--instance <instance-root>] [--product-root <product-root>]   (installs the Router/Worker team of an instance bootstrapped with --mode router-worker; REQUEST.json from: team-mode.mjs request; confirmed like a switch)',
  preview: 'preview <spec.json>   (never activates a team)',
  draft: 'draft <spec.json> <new-file.rw-draft.json>   (never activates a team)',
  verify: 'verify <spec.json> <draft.json> [--instance <instance-root>]   (never activates a team)',
  stage: 'stage <spec.json> <draft.json> <new-dir.rw-staging> --instance <instance-root>   (never activates a team)',
};
const usage = (...names) => 'usage: ' + names.map(name => `node kit/scripts/team-mode.mjs ${USAGE[name]}`).join('\n       ');

// request --instance <root> [--model <id>] [--ui]
//   Prints a REQUEST.json for the switch, drafted from profiles/project.md with the ADR's staffing and limits.
if (process.argv[2] === 'request') {
  const options = flags(process.argv.slice(3), ['--instance', '--model'], ['--ui']);
  if (!options?.['--instance']) { console.error(usage('request')); process.exit(1); }
  const instanceRoot = resolve(options['--instance']);
  const drafted = draftRequest({ teamRoot: join(instanceRoot, 'kit'), instanceRoot, ...(options['--model'] ? { model: options['--model'] } : {}), ui: options['--ui'] === true });
  if (drafted.errors) finish(drafted, false);
  for (const note of drafted.notes) writeSync(2, `note: ${note}\n`);
  finish(drafted.request, true);
}

// limits <LIMITS.json> --instance <root>
//   Changes the limits of a live Router/Worker team; confirmed like a switch.
if (process.argv[2] === 'limits') {
  const [file, ...rest] = process.argv.slice(3), options = file ? flags(rest, ['--instance']) : null;
  if (!options?.['--instance']) { console.error(usage('limits')); process.exit(1); }
  const instanceRoot = resolve(options['--instance']), common = { teamRoot: join(instanceRoot, 'kit'), instanceRoot };
  let limits; try { limits = JSON.parse(readFileSync(file, 'utf8')); } catch { finish({ errors: [{ code: 'LIMITS_REFUSED', field: 'limits', reason: `${file} is not readable JSON` }] }, false); }
  const proposal = proposeLimits({ ...common, limits });
  if (proposal.errors) finish(proposal, false);
  typedAtTerminal(proposal, 'change the limits of this team');
  finish(changeLimits({ ...common, limits, confirm: proposal.digest, atTerminal: true }), true);
}

// acknowledge <escalation id> --instance <root>
//   The owner lifts an escalated ticket's block (ADR 0011, decisions 16 and 17); confirmed like a switch.
if (process.argv[2] === 'acknowledge') {
  const [id, ...rest] = process.argv.slice(3), options = id && !id.startsWith('--') ? flags(rest, ['--instance']) : null;
  if (!options?.['--instance']) { console.error(usage('acknowledge')); process.exit(1); }
  const instanceRoot = resolve(options['--instance']), common = { teamRoot: join(instanceRoot, 'kit'), instanceRoot, id };
  const proposal = proposeAcknowledge(common);
  if (proposal.errors) finish(proposal, false);
  typedAtTerminal(proposal, `lift escalation ${proposal.escalation.id}`);
  finish(acknowledgeEscalation({ ...common, confirm: proposal.digest, atTerminal: true }), true);
}

// setup <SETUP.json> --instance <root>
//   The owner confirms the one-off commands of the next batch's setup tickets (ADR 0010, amendment of 2026-12-01); confirmed like a switch.
if (process.argv[2] === 'setup') {
  const [file, ...rest] = process.argv.slice(3), options = file ? flags(rest, ['--instance']) : null;
  if (!options?.['--instance']) { console.error(usage('setup')); process.exit(1); }
  const instanceRoot = resolve(options['--instance']);
  let commands; try { commands = JSON.parse(readFileSync(file, 'utf8'))?.commands; } catch { finish({ errors: [{ code: 'SETUP_REFUSED', field: 'setup', reason: `${file} is not readable JSON` }] }, false); }
  const common = { teamRoot: join(instanceRoot, 'kit'), instanceRoot, commands }, proposal = proposeSetup(common);
  if (proposal.errors) finish(proposal, false);
  typedAtTerminal(proposal, 'let the next batch run these setup commands, once');
  finish(confirmSetup({ ...common, confirm: proposal.digest, atTerminal: true }), true);
}

// boundary --instance <root>
//   Rebuilds the closed write boundary of a live Router/Worker team whose boundary does not hold; confirmed like a switch.
if (process.argv[2] === 'boundary') {
  const options = flags(process.argv.slice(3), ['--instance']);
  if (!options?.['--instance']) { console.error(usage('boundary')); process.exit(1); }
  const instanceRoot = resolve(options['--instance']), common = { teamRoot: join(instanceRoot, 'kit'), instanceRoot };
  const proposal = proposeRearm(common);
  if (proposal.errors) finish(proposal, false);
  typedAtTerminal(proposal, 'rebuild the write boundary of this team');
  finish(rearmBoundary({ ...common, confirm: proposal.digest, atTerminal: true }), true);
}

// switch <specialist|router-worker|rw> [REQUEST.json] [--instance <root>] [--product-root <product>]
//   Prints the proposal. At an interactive terminal it then asks for the proposal's code and switches when it is
//   typed; anywhere else it changes nothing (exit 2). A session that runs commands without a terminal cannot confirm.
//   Defaults: the request {}, the current folder as instance, the product_repo_path of its profiles/project.md.
// switch recover [--instance <root>]
//   Rolls back a switch that was interrupted.
// install REQUEST.json [--instance <root>] [--product-root <product>]
//   A switch into Router/Worker mode for an instance bootstrapped with --mode router-worker, which has no team yet.
if (process.argv[2] === 'switch' || process.argv[2] === 'install') {
  const install = process.argv[2] === 'install', [mode, ...tail] = install ? ['router-worker', ...process.argv.slice(3)] : process.argv.slice(3);
  const to = mode === 'rw' ? 'router-worker' : mode, recover = to === 'recover';
  const file = !recover && tail[0] && !tail[0].startsWith('--') ? tail[0] : null;
  const options = flags(file ? tail.slice(1) : tail, recover ? ['--instance'] : ['--instance', '--product-root']);
  if (!options || (!recover && !['specialist', 'router-worker'].includes(to)) || (install && !file)) {
    console.error(usage('switch', 'recover', 'install'));
    process.exit(1);
  }
  const instanceRoot = resolve(options['--instance'] ?? '.'), teamRoot = join(instanceRoot, 'kit');
  if (recover) { const result = recoverSwitch({ teamRoot, instanceRoot }); finish(result, true); }
  if (!existsSync(join(instanceRoot, 'kit.lock'))) finish({ errors: [{ code: 'SWITCH_REFUSED', field: 'switch', reason: `${instanceRoot} is not an instance root (no kit.lock); run from the instance root or pass --instance <instance-root>` }] }, false);
  const productRoot = options['--product-root'] ? resolve(options['--product-root']) : recordedProduct(instanceRoot);
  if (!productRoot) finish({ errors: [{ code: 'SWITCH_REFUSED', field: 'switch', reason: 'profiles/project.md records no product_repo_path; pass --product-root <product-root>' }] }, false);
  let request;
  try { request = file ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch { request = null; }
  const common = { to, request, teamRoot, instanceRoot, productRoot, firstInstall: install };
  const result = request === null ? { errors: [{ code: 'SWITCH_REFUSED', field: 'switch', reason: 'REQUEST.json is not readable JSON' }] }
    : proposeSwitch(common);
  if (result.errors) finish(result, false);
  if (to === 'specialist') writeSync(2, 'NOTE: specialist mode is deprecated (ADR 0010, amended 2026-12-16). This switch stays as the way back and as a recovery step; a team is meant to work in Router/Worker mode.\n');
  typedAtTerminal(result, install ? 'install this Router/Worker team' : `switch this team from ${result.from} to ${result.to}`);
  const switched = switchMode({ ...common, confirm: result.digest, atTerminal: true });
  if (!switched.errors && to === 'router-worker') {
    // The switch is done; a missing setting file means the defaults, so a failed write is said, not fatal.
    let line; try { line = installSetting(instanceRoot); } catch (error) { line = `WARN - profiles/external-reviewer.json could not be written (${error.code ?? error.message}); the defaults apply while it is missing`; }
    writeSync(1, line + '\n');
  }
  finish(switched, true);
}

const argv = process.argv.slice(2), flag = argv.indexOf('--instance');
const instance = flag === -1 ? [] : argv.splice(flag, 2).slice(1);
const [command, specPath, outputPath, ...rest] = argv;
const [stagingPath, ...extra] = command === 'stage' ? rest : [undefined, ...rest];
if (!['preview', 'draft', 'verify', 'stage'].includes(command) || !specPath || extra.length || (flag !== -1 && !instance[0])
  || (command === 'preview' ? outputPath !== undefined : !outputPath) || (command === 'stage' && (!stagingPath || !instance[0]))) {
  console.error(usage(...Object.keys(USAGE)));
  process.exitCode = 1;
} else {
  try {
    const options = instance[0] ? { instanceRoot: resolve(instance[0]) } : {};
    const stat = statSync(specPath);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Expected a bounded spec file');
    const spec = parseJSON(readFileSync(specPath, 'utf8'));
    if (command === 'verify' || command === 'stage') {
      const artifactStat = statSync(outputPath);
      if (!artifactStat.isFile() || artifactStat.size > 4 * 1024 * 1024) throw Error('Expected a bounded draft artifact');
    }
    const result = command === 'stage'
      ? stageTeam(spec, parseJSON(readFileSync(outputPath, 'utf8'), 4 * 1024 * 1024), resolve(stagingPath), options)
      : command === 'verify'
      ? verifyDraft(spec, parseJSON(readFileSync(outputPath, 'utf8'), 4 * 1024 * 1024), options) : draftTeam(spec, options);
    if (result.errors) { console.error(JSON.stringify(result)); process.exitCode = 2; }
    else {
      process.stdout.write(JSON.stringify(command === 'draft' ? writeDraft(result.draft, outputPath) : result, null, 2) + '\n');
      if (command === 'stage' && result.stage !== 'staged-structurally-validated') process.exitCode = 2;
    }
  } catch {
    console.error(JSON.stringify({ errors: [{ code: 'TEAM_DRAFT_FAILED', field: 'draft', reason: 'Cannot read spec or publish a new inert draft; existing artifacts are never overwritten' }] }));
    process.exitCode = 2;
  }
}
