import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, lstatSync, readdirSync, realpathSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest, parseJSON } from '../loop/contracts.mjs';
import { draftTeam, GOVERNANCE } from './draft.mjs';
import { stageTeam } from './stage.mjs';
import { makeLive } from './activate.mjs';
import { instanceOf } from './roots.mjs';
import { git, headAtStart, isRepositoryRoot, readLease, acquireLease, releaseLease } from './lease.mjs';
import { standBoundary, dropBoundary, closeBoundary, readBoundary, settingsGap, hookGap, stateOf, quotable, UNQUOTABLE, BOUNDARY_FILE } from './write-boundary.mjs';
import { randomBytes } from 'node:crypto';
import { TODO_HOOK } from './todo-hook.mjs';
import { EXIT_HOOK } from './exit-hook.mjs';
import { PRINT_HOOK } from './print-hook.mjs';
import { given as lengthGiven, givenOf, plain } from './batch-files.mjs';
import { OUTPUT_LIMIT, DEFAULT_ALLOWANCES, sized, inTeam, over, formProblem, orderProblem } from './output-sizes.mjs';

// ADR 0010: a deployed team is switched between specialist and Router/Worker mode. The live mode's own
// files (roster, delivery role files, wrappers, mode profile) are moved into holiday/<mode>/ and the
// other mode's are put in place. Shared history is never moved. The owner confirms the proposal's digest.
// Every move is announced in a journal first, so a switch that dies half-way can be rolled back.
const MODES = ['specialist', 'router-worker'];
const HOLIDAY = 'holiday', MANIFEST = 'manifest.json';
export const JOURNAL = `${HOLIDAY}/.switch-in-progress.json`;
const GUARDED = ['.claude/settings.json', BOUNDARY_FILE], HOOK = 'scripts/hooks/rw-write-boundary.mjs';
const MODE_FILE = 'profiles/team-mode.json', ROSTER = 'agents/roster.md', REGISTRY = '.claude/agents', LEDGER = 'pm-decisions.md';
// Roles of the team in either mode, the team's ledgers and its PM supplement: their files under agents/ are shared, never packed.
const SHARED_ROLES = ['pm', ...GOVERNANCE, 'chaos'];
const SHARED_AGENT_FILES = [...SHARED_ROLES, 'pm.local', 'lessons', 'lifecycle', 'self-improvement', 'templates'].map(name => `agents/${name}.md`);
const IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'];
export const DEFAULT_LIMITS = { attemptsPerTicket: 1, [OUTPUT_LIMIT]: DEFAULT_ALLOWANCES, guardianOutputShare: 6000, authorizationPerTicket: 200000, authorizationPerReviewerCall: 300000, allowedCommands: [] };
// The limits that are counts. `allowedCommands` is the list of verification commands a worker of a batch
// runs without a permission prompt; it is confirmed and changed like the counts.
export const COUNT_LIMITS = ['attemptsPerTicket', 'guardianOutputShare', 'authorizationPerTicket', 'authorizationPerReviewerCall'];
// Limits added after teams went live: a team's profile may lack them until the owner adds them with `limits`.
export const LATER_LIMITS = ['authorizationPerReviewerCall'];
export const missingLimits = limits => [...COUNT_LIMITS, OUTPUT_LIMIT].filter(key => !Object.hasOwn(sized(limits) ?? {}, key));
// As the owner reads it in the proposal, so it runs: printable ASCII on one line, no space at either end, no run of spaces to hide a tail.
export const MAX_COMMANDS = 50;
export const oneCommand = value => typeof value === 'string' && /^[\x21-\x7e]+( [\x21-\x7e]+)*$/.test(value) && value.length <= 300;
const GATE_LIMITS = ['pushGateCheck', 'pushGatePaths'];
// Variables the kit adds to the environment of every verification command it runs (batch-reference.md, "The verification environment").
// A name that could point Git, the shell, the loader or node elsewhere, or that the push-gate check sets itself, is refused.
export const MAX_ENV = 20;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/, REDIRECTING = /^(GIT_|LD_|DYLD_|XDG_|NPM_CONFIG_)|^(PATH|HOME|SHELL|ENV|BASH_ENV|IFS|CDPATH|SHELLOPTS|BASHOPTS|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|PHPRC|PHP_INI_SCAN_DIR|BASE|HEAD)$/;
// A value lands in the ledger, the batch records and the reviewers' briefs: a secret has no place in it.
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|(^|_)(API_)?KEY($|_)|(^|_)AUTH($|_)/;
const scannerPath = value => oneCommand(value) && !value.startsWith('/') && !value.endsWith('/') && !value.split('/').includes('..');
// ADR 0010, decisions 14 and 15: the gate path (main-session dispatch through the gate hook) is a setting of the team,
// stored with its mode and changed only by the switch. It is off, and turning it on in a standing team is refused.
export const GATE_PATH_OFF = 'gatePath may only be false: the gate path is not completed, and turning it on in a standing team is refused (ADR 0010, decision 15)';
const LIVE = { active: 'Live: Router/Worker mode of this team, confirmed by the owner at the switch', description: 'standing mode',
  roster: 'the specialist roster is packed under holiday/specialist.' };
const INSTALLED = { ...LIVE, active: 'Live: Router/Worker mode of this team, confirmed by the owner at its install', roster: 'the instance had no team before it.' };

// The limits in force are the ones the owner last confirmed (owner decision of 2026-11-20): the digest on the last ledger
// line of a switch into Router/Worker mode or of a change of limits, confirmed at a terminal. Null when no line carries one.
export const AT_TERMINAL = 'by its code, typed at an interactive terminal';
const BINDING = new RegExp(`^\\d{4}-\\d{2}-\\d{2} (?:MODE SWITCH|LIMITS CHANGED): .*; proposal sha256:[a-f0-9]{64} was confirmed ${AT_TERMINAL}(?:\\. .*)?; limits (sha256:[a-f0-9]{64})\\.$`);
export function boundLimits(instance) {
  let text; try { text = readFileSync(join(instance, LEDGER), 'utf8'); } catch { return null; }
  return text.split(/\r?\n/).reduce((last, line) => BINDING.exec(line)?.[1] ?? last, null);
}
// The validator's warning for a live team: limits no ledger line binds start no batch. Null when a line binds them.
export function unboundLimits(instance) {
  let limits; try { limits = JSON.parse(readFileSync(join(instance, MODE_FILE), 'utf8')).limits; } catch { return null; }
  if (!limits || boundLimits(instance) === digest(limits)) return null;
  return `no line of ${LEDGER} binds the limits in ${MODE_FILE}, so the next batch is refused. If a rotation moved the line to an archive, put the newest MODE SWITCH or LIMITS CHANGED line that ends in "limits sha256:..." back into ${LEDGER}; if the limits were edited by hand, the owner confirms them at an interactive terminal with: team-mode.mjs limits <LIMITS.json> --instance <instance-root>`;
}

// Only a person confirms limits or lifts an escalation: the kit's command reads the code from a real terminal. `node --test` sets NODE_TEST_CONTEXT.
// A faked terminal or test context is not detected (ADR 0010 amendment of 2026-11-20).
export const byPerson = atTerminal => atTerminal === true && (process.stdin.isTTY === true || Boolean(process.env.NODE_TEST_CONTEXT));
const NOT_BY_PERSON = 'takes effect only when the owner types its code at an interactive terminal, with: node kit/scripts/team-mode.mjs';

class Refusal extends Error { constructor(code, reason) { super(reason); this.code = code; } }
const need = (condition, reason, code = 'SWITCH_REFUSED') => { if (!condition) throw new Refusal(code, reason); };
const refusal = error => ({ errors: [{ code: error instanceof Refusal ? error.code : 'SWITCH_REFUSED', field: 'switch', reason: String(error?.message ?? 'The switch could not be prepared') }] });
const isFile = path => Boolean(lstatSync(path, { throwIfNoEntry: false })?.isFile());
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const safePath = path => typeof path === 'string' && path.length > 0 && !path.startsWith('/') && !path.split('/').some(part => part === '' || part === '.' || part === '..');
const inRegistry = path => path.startsWith(`${REGISTRY}/`);
const GOVERNANCE_FILES = SHARED_ROLES.map(role => `agents/${role}.md`);
// What may be a mode's own file. Anything else named by a profile or a manifest is refused, not moved.
const OWN = {
  specialist: path => path === ROSTER || path === MODE_FILE || inRegistry(path) || (/^agents\/[^/]+\.md$/.test(path) && !SHARED_AGENT_FILES.includes(path)),
  'router-worker': path => path === ROSTER || path === MODE_FILE || inRegistry(path) || /^agents\/(worker-(exec|check|guard)|router-worker-(contract|router|review))\.md$/.test(path),
  // An instance bootstrapped with --mode router-worker, before its team is installed: it owns nothing.
  none: () => false,
};
// What a first switch into Router/Worker may create: the mode's own files, and a governance role file that is missing.
const installable = path => OWN['router-worker'](path) || GOVERNANCE_FILES.includes(path);

function filesUnder(instance, folder) {
  const found = [], walk = relative => {
    for (const entry of readdirSync(join(instance, relative), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${relative}/${entry.name}`); else if (entry.isFile()) found.push(`${relative}/${entry.name}`);
    }
  };
  if (exists(join(instance, folder))) walk(folder);
  return found;
}
const registryFiles = instance => filesUnder(instance, REGISTRY);

// What shows that the instance has, or had, a team. Only an instance with none of it gets a first install.
// A file the desktop drops into a folder (.DS_Store) shows nothing.
function teamSigns(instance) {
  const agents = exists(join(instance, 'agents')) ? readdirSync(join(instance, 'agents')).map(name => `agents/${name}`) : [];
  const delivery = agents.filter(path => /^agents\/[^/]+\.md$/.test(path) && OWN.specialist(path) && !OWN['router-worker'](path) && isFile(join(instance, path)));
  let ledger = ''; try { ledger = readFileSync(join(instance, LEDGER), 'utf8'); } catch { /* no ledger, no switch */ }
  return [...[ROSTER, MODE_FILE].filter(path => exists(join(instance, path))), ...registryFiles(instance), ...delivery,
    ...filesUnder(instance, HOLIDAY).filter(path => !path.endsWith('/.DS_Store')),
    ...(/^\d{4}-\d{2}-\d{2} MODE SWITCH: /m.test(ledger) ? [`a MODE SWITCH line in ${LEDGER}`] : [])];
}

function currentMode(instance) {
  const mode = readJSON(join(instance, MODE_FILE));
  if (mode?.mode === 'router-worker' && mode.status === 'live') return { name: 'router-worker', profile: mode, signs: [MODE_FILE] };
  const signs = teamSigns(instance);
  return { name: signs.length ? 'specialist' : 'none', profile: null, signs };
}

// The specialist team's own files: its roster, everything in the wrapper registry, and the role file the
// roster's own table names for each role that is not the PM or a governance role.
function specialistFiles(instance, signs) {
  // An unanswered placeholder such as {{NAME | default:X}} holds a pipe of its own; it is one cell.
  // An escaped pipe is text; a linked cell names its target.
  const cells = line => line.replace(/\{\{[^}]*\}\}/g, 'placeholder').replace(/\\\|/g, ' ').split('|').slice(1, -1)
    .map(cell => cell.trim().replace(/^\[[^\]]*\]\(([^)]*)\)$/, '$1').replace(/^[`*_]+|[`*_]+$/g, ''));
  need(isFile(join(instance, ROSTER)), `${ROSTER} is missing, yet the instance has a team (${signs.slice(0, 5).join(', ')}); put the roster back, or remove those files by hand if no team was ever installed`);
  const lines = readFileSync(join(instance, ROSTER), 'utf8').split('\n'), roles = [];
  let tables = 0;
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].startsWith('|') ? cells(lines[i]).map(cell => cell.toLowerCase()) : [], id = header.findIndex(cell => cell === 'role id' || cell === 'role'), file = header.indexOf('role file');
    if (id < 0 || file < 0) continue;
    tables++;
    for (let j = i + 2; j < lines.length && lines[j].startsWith('|'); j++) roles.push([cells(lines[j])[id], cells(lines[j])[file]]);
  }
  need(tables > 0, `${ROSTER} has no table with a role column and a "Role file" column; the specialist team's role files cannot be told from it`);
  // A role whose file cannot be read from the table would stay live in the other mode, so the switch stops instead.
  const delivery = roles.filter(([role]) => role && !SHARED_ROLES.includes(role)).map(([role, path]) => {
    need(safePath(path) && /^agents\/[^/]+\.md$/.test(path) && !SHARED_AGENT_FILES.includes(path) && path !== ROSTER, `${ROSTER} does not name a role file under agents/ for the role ${role}`);
    return path;
  });
  return [...new Set([ROSTER, MODE_FILE, ...registryFiles(instance), ...delivery])].filter(path => isFile(join(instance, path))).sort();
}

function checkProduct(productRoot) {
  need(typeof productRoot === 'string' && isRepositoryRoot(productRoot), 'The product root must be the top of its own Git repository');
  const status = git(productRoot, 'status', '--porcelain'), gitDir = git(productRoot, 'rev-parse', '--absolute-git-dir')?.trim();
  need(status !== null && gitDir, 'The state of the product repository cannot be read');
  const busy = IN_PROGRESS.filter(name => exists(join(gitDir, name)));
  need(!busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
  const changed = status.split('\n').filter(Boolean).map(line => line.slice(3));
  need(!changed.length, `The product repository has uncommitted changes (${changed.slice(0, 10).join(', ')}${changed.length > 10 ? ', ...' : ''}); commit or discard them before switching`);
  need(readLease({ productRoot }).status === 'free', 'A batch holds the lock on the product repository; close it before switching');
}

// The product repository bootstrap recorded in the project profile; null when that was never answered.
export function recordedProduct(instance) {
  let text; try { text = readFileSync(join(instance, 'profiles/project.md'), 'utf8'); } catch { return null; }
  const value = /^\s*product_repo_path:\s*"?([^"\n]+?)"?\s*$/m.exec(text)?.[1];
  if (!value || value.includes('{{')) return null;
  try { return realpathSync(resolve(instance, value)); } catch { return resolve(instance, value); }
}

// `partial`: limits to change, judged for their form alone; what they give together with the others is judged once merged.
export function limitsOf(request, { partial = false } = {}) {
  const given = sized(request?.limits ?? {});
  // The push-gate check is optional, so that the limits of a team without one keep their digest: batch-reference.md, "The push-gate check".
  need(given && typeof given === 'object' && !Array.isArray(given) && Object.keys(given).every(key => Object.hasOwn(DEFAULT_LIMITS, key) || GATE_LIMITS.includes(key) || key === 'verificationEnv')
    && COUNT_LIMITS.every(key => given[key] === undefined || (Number.isSafeInteger(given[key]) && given[key] >= 1)) && (given.attemptsPerTicket ?? 1) <= 3, 'limits may only set the known limits to positive integers');
  const form = formProblem(given); need(!form, form);
  need(given.pushGateCheck === undefined || given.pushGateCheck === null || oneCommand(given.pushGateCheck), `pushGateCheck must be null or one command on one line of at most 300 printable ASCII characters with single spaces${lengthGiven(given.pushGateCheck, 300)}`);
  const scanner = given.pushGatePaths ?? null;
  need(scanner === null || (Array.isArray(scanner) && scanner.length >= 1 && scanner.length <= MAX_COMMANDS && new Set(scanner).size === scanner.length && scanner.every(scannerPath)),
    `pushGatePaths must list 1 to ${MAX_COMMANDS} distinct paths in the product (files, or folders as "ci" or "ci/**"; relative, no ".." part, printable ASCII with single spaces), or be null`);
  need(Boolean(given.pushGateCheck) === Boolean(scanner), 'pushGateCheck and pushGatePaths go together: give with the check every file of the product it reads (its script, configuration, allowlist) as pushGatePaths, and set both to null to remove it');
  const env = given.verificationEnv ?? null, names = env && typeof env === 'object' && !Array.isArray(env) ? Object.keys(env) : null;
  need(env === null || (names && names.length >= 1 && names.length <= MAX_ENV && names.every(name => ENV_NAME.test(name) && name.length <= 100 && typeof env[name] === 'string' && /^[\x20-\x7e]*$/.test(env[name]) && env[name].length <= 300)),
    `verificationEnv must map 1 to ${MAX_ENV} names (capitals, digits and _, not starting with a digit) to values of at most 300 printable ASCII characters on one line, or be null${givenOf((names ?? []).map(name => [plain(name), env[name]]), 300)}`);
  const redirecting = (names ?? []).filter(name => REDIRECTING.test(name));
  need(!redirecting.length, `verificationEnv may not set ${redirecting.join(', ')}: such a variable could redirect Git, the shell, the loader or node, or is set by the push-gate check itself`);
  const secret = (names ?? []).filter(name => SECRET_NAME.test(name));
  need(!secret.length, `verificationEnv may not set ${secret.join(', ')}: its value would be written to the ledger, the batch records and the reviewers' briefs, and a secret has no place there; give the product's own configuration the secret instead`);
  const commands = given.allowedCommands === undefined ? [] : given.allowedCommands, rule = `allowedCommands must list at most ${MAX_COMMANDS} distinct commands, each on one line of at most 300 printable ASCII characters with single spaces`;
  need(Array.isArray(commands) && commands.length <= MAX_COMMANDS, rule);
  const unfit = commands.findIndex(command => !oneCommand(command)), repeated = commands.findIndex((command, i) => commands.indexOf(command) !== i), named = i => String(JSON.stringify(commands[i])).slice(0, 80);
  need(unfit < 0, `${rule}: ${named(unfit)} is not one such command${lengthGiven(commands[unfit], 300)}`);
  need(repeated < 0, `${rule}: ${named(repeated)} is listed twice`);
  const limits = over(DEFAULT_LIMITS, { ...given, allowedCommands: [...commands] }), order = partial ? null : orderProblem(limits);
  need(!order, order);
  return limits;
}

// A packed team, checked: every file the manifest names may belong to that mode, is there, and is unchanged.
function packedTeam(instance, mode) {
  const folder = join(instance, HOLIDAY, mode), manifest = readJSON(join(folder, MANIFEST));
  if (!manifest) return null;
  need(manifest.mode === mode && Array.isArray(manifest.files), `holiday/${mode}/${MANIFEST} is not a manifest of a packed ${mode} team`);
  for (const entry of manifest.files) {
    need(safePath(entry?.path) && OWN[mode](entry.path), `holiday/${mode}/${MANIFEST} names ${entry?.path}, which is not a file of a ${mode} team`);
    need(isFile(join(folder, entry.path)) && bytesDigest(readFileSync(join(folder, entry.path))) === entry.digest, `holiday/${mode}/${entry.path} is missing or was edited after it was packed`);
  }
  return { folder, manifest, digest: digest(manifest) };
}

// Everything the switch would do, without doing it.
function plan({ to, request, teamRoot, instanceRoot, productRoot, firstInstall = false }) {
  need(MODES.includes(to), `The mode must be one of: ${MODES.join(', ')}`);
  need(request && typeof request === 'object' && !Array.isArray(request), 'The request must be a JSON object: {"spec"?: {...}, "limits"?: {...}}');
  // Refused here, before anything else, rather than by every batch's "before".
  need(to !== 'router-worker' || typeof productRoot !== 'string' || quotable(productRoot), UNQUOTABLE);
  need(request.gatePath === undefined || request.gatePath === false, GATE_PATH_OFF);
  const kit = resolve(teamRoot);
  let instance;
  try { instance = instanceOf(kit, instanceRoot); } catch (error) { need(false, `Router/Worker mode needs the two-root layout (${error.message}); migrate the deployment with scripts/migrate-to-instance.sh first`); }
  need(instance, 'An instance root is required');
  need(!exists(join(instance, JOURNAL)), 'An earlier switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>', 'SWITCH_INTERRUPTED');
  const live = currentMode(instance);
  // A first install and a switch are told apart, so neither packs or creates a team the owner did not mean to.
  need(firstInstall === (live.name === 'none'), firstInstall ? `This instance already has a team (${live.signs.slice(0, 5).join(', ')}); change its mode with: team-mode.mjs switch ${to === 'router-worker' ? 'rw' : to} [REQUEST.json]`
    : 'This instance has no team yet; the owner installs a Router/Worker team with: team-mode.mjs install REQUEST.json');
  need(!firstInstall || to === 'router-worker', 'Only a Router/Worker team is installed by the kit; a specialist team is staffed by the bootstrap interview (docs/staffing.md)');
  need(live.name !== to, `The team is already in ${to} mode`);
  need(live.name !== 'router-worker' || !inReview(instance), IN_REVIEW);

  // The live mode's own files, which go on holiday.
  let pack = [];
  if (live.name === 'specialist') pack = specialistFiles(instance, live.signs);
  else if (live.name === 'router-worker') {
    need(Array.isArray(live.profile.ownFiles), 'The mode profile does not list the files of the Router/Worker team');
    const foreign = live.profile.ownFiles.filter(path => !safePath(path) || !OWN['router-worker'](path));
    need(!foreign.length, `The mode profile lists files that are not Router/Worker files: ${foreign.slice(0, 5).join(', ')}`);
    pack = [...new Set([...live.profile.ownFiles, ...registryFiles(instance)])].filter(path => isFile(join(instance, path))).sort();
  }

  // A packed team is never overwritten. A stray file in the folder (a .DS_Store) is not a packed team.
  const taken = exists(join(instance, HOLIDAY, live.name, MANIFEST)) ? [MANIFEST] : pack.filter(path => exists(join(instance, HOLIDAY, live.name, path)));
  need(!taken.length, `holiday/${live.name} already holds a packed team (${taken.slice(0, 5).join(', ')}); it is never overwritten. Move it away by hand if it is not needed`);

  // Hooks must be able to run only where the team is going into Router/Worker mode.
  const gap = settingsGap(instance, { hooksNeeded: to === 'router-worker' }) ?? (to === 'router-worker' ? [HOOK, TODO_HOOK, EXIT_HOOK, PRINT_HOOK].map(path => hookGap(join(kit, path))).find(Boolean) ?? null : null);
  need(!gap, `${gap}; the switch changes the team's hooks and will not guess`);

  const packed = packedTeam(instance, to), base = { schemaVersion: 1, stage: 'switch-proposed', from: live.name, to, pack };
  // The team is bound to one product repository: the one its Router/Worker spec names.
  const boundSpec = live.profile?.spec ?? (to === 'router-worker' && packed ? readJSON(join(packed.folder, MODE_FILE))?.spec : null) ?? request.spec;
  need(boundSpec?.project?.productRoot === productRoot, 'The product root given is not the product repository this team is bound to');
  const recorded = live.profile || packed ? null : recordedProduct(instance);
  need(recorded === null || recorded === productRoot, 'The product root given is not the product repository recorded in profiles/project.md');
  checkProduct(productRoot);

  if (packed) {
    need(to === 'specialist' || request.spec === undefined || digest(request.spec) === digest(boundSpec),
      'A packed Router/Worker team exists and comes back as it was packed; to draft another one, move holiday/router-worker away first');
    const install = packed.manifest.files.map(entry => entry.path).sort(), blocked = install.filter(path => exists(join(instance, path)) && !pack.includes(path));
    need(!blocked.length, `These files are in the way of the packed ${to} team: ${blocked.slice(0, 5).join(', ')}`);
    const profile = to === 'router-worker' ? readJSON(join(packed.folder, MODE_FILE)) : null;
    need(request.limits === undefined, `A packed team comes back with the limits it was packed with${profile ? ` (${JSON.stringify(profile.limits)})` : ''}; to set others, move holiday/${to} away and switch with a new request`);
    // A team packed before the setting existed lacks it: it is off, the default.
    need(!profile || profile.gatePath === undefined || profile.gatePath === false, `The packed team's ${MODE_FILE} turns the gate path on; ${GATE_PATH_OFF}`);
    return { kit, instance, live, kind: 'restore', packed,
      body: { ...base, ...(profile ? { dispatch: profile.dispatch, gatePath: false, limits: profile.limits, staffing: profile.staffing } : {}), install, kept: [], restoreManifestDigest: packed.digest } };
  }
  need(to === 'router-worker', 'No packed specialist team under holiday/specialist');
  const spec = request.spec;
  need(spec && typeof spec === 'object', 'A Router/Worker team spec is required: {"spec": {...}, "limits"?: {...}}');
  const limits = limitsOf(request), drafted = draftTeam(spec, { teamRoot: kit, instanceRoot: instance });
  need(!drafted.errors, `The team cannot be drafted: ${drafted.errors?.[0]?.reason}`);
  const draft = drafted.draft, scratch = realpathSync(mkdtempSync(join(tmpdir(), 'rw-switch-')));
  // A full copy is staged and validated before the standing team is touched.
  try {
    const staged = stageTeam(spec, draft, join(scratch, 'team.rw-staging'), { teamRoot: kit, instanceRoot: instance });
    need(!staged.errors, `Staging the team failed: ${staged.errors?.[0]?.reason}`);
    need(staged.stage === 'staged-structurally-validated', `The staged team is ${staged.stage}: ${staged.validator.failures.slice(0, 3).join(' | ')}`);
    need(staged.unstaffed.length === 0, `Enabled workflow duties are unstaffed: ${staged.unstaffed.map(entry => `${entry.workflow}/${entry.role}`).slice(0, 8).join(', ')}`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  // A file of the draft that is already there and is not being packed stays as the team wrote it. Only a shared
  // (governance) role file may be in that position; anything else is in the way.
  const present = Object.keys(draft.files).filter(path => exists(join(instance, path)) && !pack.includes(path)).sort();
  const blocked = present.filter(path => OWN['router-worker'](path));
  need(!blocked.length, `These files are in the way of the Router/Worker team: ${blocked.slice(0, 5).join(', ')}`);
  const install = Object.keys(draft.files).filter(path => !present.includes(path)).sort(), foreign = install.filter(path => !safePath(path) || !installable(path));
  need(!foreign.length, `The draft would create files that are not Router/Worker files: ${foreign.slice(0, 5).join(', ')}`);
  return { kit, instance, live, kind: 'draft', draft, spec, limits,
    body: { ...base, dispatch: 'engine', gatePath: false, limits, staffing: { ...spec.profiles, ...(spec.governance ?? {}) }, project: spec.project,
      // Workflows the request does not enable; every other one is enabled.
      workflowsNotEnabled: Object.fromEntries(Object.entries(spec.workflowStates ?? {}).filter(([, state]) => state?.status !== 'enabled').map(([id, state]) => [id, state?.status])), install, kept: present, specDigest: digest(spec), draftDigest: draft.digest } };
}

export function proposeSwitch(options) {
  try { const { body } = plan(options); return { ...body, digest: digest(body) }; } catch (error) { return refusal(error); }
}

function validateDeployment(kit, instance) {
  const run = spawnSync('bash', [join(kit, 'scripts/validate-team.sh'), '--mode', 'deployment', instance],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' } });
  const lines = (run.stdout ?? '').split('\n'), verdict = (lines.filter(line => line.startsWith('RESULT: ')).pop() ?? '').slice('RESULT: '.length);
  return { ok: run.status === 0 && verdict.startsWith('DEPLOYMENT-STRUCTURALLY-COMPLETE'), verdict: `${verdict || 'no verdict'} ${lines.filter(line => line.startsWith('FAIL - ')).slice(0, 3).join(' | ')}`.trim() };
}

const prune = folder => { try { rmdirSync(folder); return true; } catch { return false; } };
// Removes directories a move left empty, from the deepest up to (not including) `stop`.
function pruneUp(from, stop) { for (let dir = dirname(from); dir.startsWith(stop) && dir !== stop && prune(dir); dir = dirname(dir)); }

// ADR 0010, decision 12: the write-limit hook belongs to Router/Worker mode. The team's settings and the
// boundary file are copied aside first, so a switch that fails or dies puts them back byte for byte.
function setWriteLimits(instance, kit, to, productRoot, backupName) {
  const backup = join(instance, HOLIDAY, backupName), present = GUARDED.filter(path => isFile(join(instance, path)));
  mkdirSync(backup, { recursive: true });
  for (const path of present) copyFileSync(join(instance, path), join(backup, String(GUARDED.indexOf(path))));
  // Written last: it says the copies are whole, and which of the two files existed.
  writeFileSync(join(backup, 'complete'), JSON.stringify(present));
  if (to === 'specialist') return dropBoundary({ teamRoot: instance });
  standTeam(instance, kit, productRoot);
}
// The closed boundary of a standing team, with the mode's hooks registered.
export const standTeam = (instance, kit, productRoot) => standBoundary({ teamRoot: instance, productRoot, hookPath: join(kit, HOOK), todoHookPath: join(kit, TODO_HOOK), exitHookPath: join(kit, EXIT_HOOK), printHookPath: join(kit, PRINT_HOOK), wrappers: workerWrappers(instance) });
// The wrapper the live roster names for a role, by the name its file declares: {name}, or {gap} saying why there is none.
export function rosterWrapper(instance, role) {
  let roster; try { roster = readFileSync(join(instance, ROSTER), 'utf8'); } catch { return { gap: `${ROSTER} cannot be read` }; }
  const row = roster.split('\n').filter(line => line.startsWith('|')).map(line => line.split('|').slice(1, -1).map(cell => cell.trim())).find(cells => cells[0] === role);
  const name = /^\.claude\/agents\/([A-Za-z0-9._-]+)\.md$/.exec(row?.[2] ?? '')?.[1];
  if (!name || !isFile(join(instance, REGISTRY, `${name}.md`))) return { gap: `The roster does not name a wrapper file for ${role}` };
  // The runtime knows an agent by the name in its frontmatter; the boundary must carry that same name.
  const declared = /^---\n[\s\S]*?^name:\s*"?([^"\n]+?)"?\s*$[\s\S]*?^---$/m.exec(readFileSync(join(instance, REGISTRY, `${name}.md`), 'utf8'))?.[1];
  return declared === name ? { name } : { gap: `${REGISTRY}/${name}.md declares the name ${declared ?? '(none)'}; a wrapper file and its name must be the same` };
}
// The three workers as the live roster names them, whatever their wrappers are called.
export function workerWrappers(instance) {
  return Object.fromEntries(['exec', 'check', 'guard'].map(duty => {
    const found = rosterWrapper(instance, `worker-${duty}`);
    need(found.name, `${found.gap}; the write limits could not name that worker`);
    return [duty, found.name];
  }));
}
// A batch in review keeps the team as it is until its review is over (ADR 0011, decision 4).
const IN_REVIEW = 'A batch of this team is in review; finish the review with rw-batch.mjs review-brief, or abort the batch with: rw-batch.mjs abort --instance <instance-root>';
const inReview = instance => { const boundary = readBoundary(instance); return Boolean(boundary) && stateOf(boundary) === 'review'; };
function restoreWriteLimits(instance, backupName) {
  if (typeof backupName !== 'string' || !/^\.switch-backup-[a-f0-9]+$/.test(backupName)) return;
  const backup = join(instance, HOLIDAY, backupName), present = readJSON(join(backup, 'complete'));
  if (Array.isArray(present)) for (const path of GUARDED) {
    const copy = join(backup, String(GUARDED.indexOf(path)));
    if (present.includes(path)) { need(isFile(copy), `The copy of ${path} kept aside by the switch is missing; restore it by hand`, 'SWITCH_INTERRUPTED'); mkdirSync(dirname(join(instance, path)), { recursive: true }); copyFileSync(copy, join(instance, path)); }
    else { rmSync(join(instance, path), { force: true }); pruneUp(join(instance, path), instance); }
  }
  dropBackup(backup);
}
// 'complete' goes first: a removal that dies half-way leaves copies nothing will read as a full backup.
function dropBackup(backup) { rmSync(join(backup, 'complete'), { force: true }); rmSync(backup, { recursive: true, force: true }); }

// Undoes a journaled switch, whether it was this call's or one that died earlier. Only files the journal
// announced are touched, and a file is moved back only where its place is empty.
function rollBack(instance, journal) {
  const out = join(instance, HOLIDAY, journal.from), into = join(instance, HOLIDAY, journal.to);
  restoreWriteLimits(instance, journal.backup);
  // What the switch put in place goes first. A path it also packed still holds the old file unless that file is on holiday.
  for (const path of journal.install) {
    const live = join(instance, path);
    if (!exists(live) || (journal.pack.includes(path) && !exists(join(out, path)))) continue;
    if (journal.kind === 'restore' && !exists(join(into, path))) { mkdirSync(dirname(join(into, path)), { recursive: true }); renameSync(live, join(into, path)); }
    else if (journal.kind === 'draft') rmSync(live, { force: true });
  }
  for (const path of journal.pack) {
    const live = join(instance, path), away = join(out, path);
    if (exists(away) && !exists(live)) { mkdirSync(dirname(live), { recursive: true }); renameSync(away, live); pruneUp(away, out); }
  }
  rmSync(join(out, MANIFEST), { force: true }); prune(out);
  // A restore that died after it cleared the holiday folder: the folder gets its manifest back.
  if (journal.kind === 'restore' && journal.restoreManifest && exists(into) && !exists(join(into, MANIFEST))) writeFileSync(join(into, MANIFEST), JSON.stringify(journal.restoreManifest, null, 2) + '\n');
  // The switch's own lock. A switch that died before it recorded the lock is known by this team's name and by its start time.
  const held = journal.productRoot ? readLease({ productRoot: journal.productRoot }).lease : null;
  const ours = held && (journal.lease ? held.digest === journal.lease : held.teamRoot === instance && held.acquiredAt >= journal.startedAt);
  const released = ours ? releaseLease({ productRoot: journal.productRoot, lease: held.digest }) : null;
  need(!released?.errors, `The team was put back, but the lock on the product repository could not be released (${released?.errors?.[0]?.reason}); then run: team-mode.mjs switch recover --instance <instance-root>`, 'SWITCH_INTERRUPTED');
  rmSync(join(instance, `${JOURNAL}.tmp`), { force: true }); rmSync(join(instance, JOURNAL), { force: true }); prune(join(instance, HOLIDAY));
}

export function recoverSwitch({ teamRoot, instanceRoot }) {
  try {
    const instance = instanceOf(resolve(teamRoot), instanceRoot);
    need(instance, 'An instance root is required');
    need(exists(join(instance, JOURNAL)), 'There is no interrupted switch to roll back');
    const journal = readJSON(join(instance, JOURNAL));
    const unreadable = 'The journal of the interrupted switch cannot be read; restore the team by hand from holiday/';
    need(journal && Object.hasOwn(OWN, journal.from) && MODES.includes(journal.to) && journal.from !== journal.to && ['draft', 'restore'].includes(journal.kind)
      && Array.isArray(journal.pack) && Array.isArray(journal.install) && [...journal.pack, ...journal.install].every(safePath)
      && (journal.lease === null || typeof journal.lease === 'string') && typeof journal.productRoot === 'string' && typeof journal.startedAt === 'string', unreadable);
    // The journal is obeyed only for files that may belong to the two modes; it never moves or deletes shared history.
    const foreign = [...journal.pack.filter(path => !OWN[journal.from](path)), ...journal.install.filter(path => !(journal.kind === 'draft' ? installable(path) : OWN[journal.to](path)))];
    need(!foreign.length, `The journal names files that are not a mode's own (${foreign.slice(0, 5).join(', ')}); restore the team by hand from holiday/`);
    const copies = readdirSync(join(instance, HOLIDAY)).filter(name => name.startsWith('.switch-backup-'));
    need(typeof journal.backup === 'string' && /^\.switch-backup-[a-f0-9]+$/.test(journal.backup) && copies.every(name => name === journal.backup),
      'The journal does not name the copy of the settings the switch kept aside, or another copy is present; restore .claude/settings.json by hand from holiday/');
    rollBack(instance, journal);
    appendToLedger(join(instance, LEDGER), `${new Date().toISOString().slice(0, 10)} MODE SWITCH ROLLED BACK: the interrupted switch from ${journal.from} to ${journal.to} was undone by switch recover; ${journal.from === 'none' ? 'the instance has no team again' : `the team is in ${journal.from} mode`}.\n`);
    const record = { schemaVersion: 1, stage: 'switch-rolled-back', mode: journal.from, abandoned: journal.to };
    return { ...record, digest: digest(record) };
  } catch (error) { return refusal(error); }
}

export function switchMode({ confirm, validate, atTerminal, ...options }) {
  let planned;
  try { planned = plan(options); } catch (error) { return refusal(error); }
  const { instance, kit, live, body, kind, packed, draft, spec, limits } = planned, proposalDigest = digest(body), to = body.to, productRoot = options.productRoot;
  if (confirm !== proposalDigest) return { errors: [{ code: 'SWITCH_NOT_CONFIRMED', field: 'switch', reason: 'A switch is confirmed by the digest of its proposal; this digest is not the current proposal' }] };
  if (to === 'router-worker' && !byPerson(atTerminal)) return { errors: [{ code: 'SWITCH_NOT_CONFIRMED', field: 'switch', reason: `A switch into Router/Worker mode ${NOT_BY_PERSON} switch` }] };

  const journalPath = join(instance, JOURNAL), out = join(instance, HOLIDAY, live.name), into = join(instance, HOLIDAY, to);
  const started = { schemaVersion: 1, from: live.name, to, kind, pack: body.pack, install: body.install, lease: null, productRoot, startedAt: new Date().toISOString(), backup: `.switch-backup-${randomBytes(6).toString('hex')}`,
    ...(kind === 'restore' ? { restoreManifest: packed.manifest } : {}) };
  // The journal comes before the lock, so a switch that dies holding the lock can always be found and undone.
  try { mkdirSync(join(instance, HOLIDAY), { recursive: true }); writeFileSync(journalPath, JSON.stringify(started, null, 2) + '\n', { flag: 'wx' }); }
  catch (error) { prune(join(instance, HOLIDAY)); return refusal(new Refusal('SWITCH_REFUSED', `The switch could not be started: ${error?.code ?? error?.message}`)); }
  // The product is locked for the length of the switch, so no batch can start half-way through it.
  const lock = acquireLease({ teamRoot: instance, productRoot, command: true });
  if (lock.errors) {
    rmSync(journalPath, { force: true }); prune(join(instance, HOLIDAY));
    return refusal(new Refusal('SWITCH_REFUSED', 'The lock on the product repository could not be taken; a batch may have started'));
  }
  const lease = lock.lease.digest, journal = { ...started, lease }, at = new Date().toISOString();
  let verdict = 'restored-as-packed', leftInHoliday = [];
  try {
    writeFileSync(`${journalPath}.tmp`, JSON.stringify(journal, null, 2) + '\n'); renameSync(`${journalPath}.tmp`, journalPath);
    // A copy an earlier, finished switch left behind when it died in its last clean-up.
    for (const name of readdirSync(join(instance, HOLIDAY))) if (name.startsWith('.switch-backup-') && name !== journal.backup) dropBackup(join(instance, HOLIDAY, name));
    // 1. The live mode's own files go on holiday.
    const manifest = { schemaVersion: 1, mode: live.name, files: [] };
    for (const path of body.pack) {
      const from = join(instance, path), away = join(out, path);
      manifest.files.push({ path, digest: bytesDigest(readFileSync(from)) });
      mkdirSync(dirname(away), { recursive: true }); renameSync(from, away);
    }
    if (live.name !== 'none') { mkdirSync(out, { recursive: true }); writeFileSync(join(out, MANIFEST), JSON.stringify(manifest, null, 2) + '\n'); }

    // 2. The other mode's files are put in place.
    if (kind === 'restore') {
      for (const path of body.install) { mkdirSync(dirname(join(instance, path)), { recursive: true }); renameSync(join(packed.folder, path), join(instance, path)); }
    } else {
      for (const path of body.install) { mkdirSync(dirname(join(instance, path)), { recursive: true }); writeFileSync(join(instance, path), draft.files[path], { flag: 'wx' }); }
      makeLive(instance, body.install, live.name === 'none' ? INSTALLED : LIVE);
      // Governance role files the switch had to create are shared from now on: they are not the mode's own.
      const mode = { ...parseJSON(draft.files[MODE_FILE]), status: 'live', launchable: true, dispatch: 'engine', gatePath: false, limits, staffing: body.staffing, spec,
        specDigest: body.specDigest, draftDigest: draft.digest, confirmedProposal: proposalDigest,
        // The commits made after this one are the team's to have reviewed (outside-commits.mjs).
        reviewsFrom: { commit: headAtStart(productRoot) }, ownFiles: body.install.filter(OWN['router-worker']) };
      writeFileSync(join(instance, MODE_FILE), JSON.stringify(mode, null, 2) + '\n');
    }

    setWriteLimits(instance, kit, to, productRoot, journal.backup);

    // 3. A Router/Worker team must be a complete deployment where it stands; the kit may have changed since it
    // was packed. A specialist team comes back byte for byte as it was packed.
    if (to === 'router-worker') {
      const checked = (validate ?? (() => validateDeployment(kit, instance)))(instance);
      verdict = checked.verdict;
      need(checked.ok, `The switched team fails the deployment validator: ${checked.verdict}`);
    }
    // 4. What is live is no longer on holiday. Anything else found in that folder is left where it is.
    if (kind === 'restore') {
      rmSync(join(into, MANIFEST), { force: true });
      for (const path of body.install) pruneUp(join(into, path), into);
      if (!prune(into)) leftInHoliday = readdirSync(into).sort();
    }
    // 5. The lock is given back and the ledger written while the journal still stands: a death here is found and undone.
    need(releaseLease({ productRoot, lease }).status === 'free', 'The lock on the product repository could not be released');
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} MODE SWITCH: from ${live.name} to ${to}; proposal ${proposalDigest} was confirmed ${byPerson(atTerminal) ? AT_TERMINAL : 'by a program that called the switch directly, not at a terminal'}. ${live.name === 'none' ? 'Installed on an instance that had no team' : `${body.pack.length} file(s) packed under holiday/${live.name}`}${to === 'router-worker' && body.limits ? `; limits ${digest(body.limits)}` : ''}.\n`);
    rmSync(journalPath); dropBackup(join(instance, HOLIDAY, journal.backup)); prune(join(instance, HOLIDAY));
  } catch (error) {
    try { rollBack(instance, journal); } catch (undo) {
      return { errors: [{ code: 'SWITCH_INTERRUPTED', field: 'switch', reason: `The switch failed (${error?.message}) and could not be rolled back (${undo?.message}); run: team-mode.mjs switch recover --instance <instance-root>` }] };
    }
    return refusal(error);
  }
  const record = { schemaVersion: 1, stage: 'mode-switched', mode: to, from: live.name, proposalDigest, packed: body.pack, installed: body.install, kept: body.kept, leftInHoliday, validator: verdict, switchedAt: at };
  return { ...record, digest: digest(record) };
}

// The limits of a live Router/Worker team are set at the switch; this changes them afterwards, by the same confirmation.
// A change of limits that died before its rename leaves the new profile beside the live one. When the last ledger line binds
// its limits, the owner confirmed it and the rename is finished; any other leftover was never confirmed and is removed. Only a
// change confirmed at a terminal does either: a session can write the leftover and the ledger, and a proposal changes nothing.
const LEFTOVER = `${MODE_FILE}.tmp`;
const confirmedLeftover = (instance, profile, left) => Boolean(left?.limits) && boundLimits(instance) === digest(left.limits) && digest({ ...profile, limits: left.limits }) === digest(left);
function inForce(instance, live) {
  const left = exists(join(instance, LEFTOVER)) ? readJSON(join(instance, LEFTOVER)) : undefined, finishing = left !== undefined && confirmedLeftover(instance, live, left);
  return { left, finishing, profile: finishing ? left : live };
}
export const limitsInForce = instance => inTeam(inForce(instance, currentMode(instance).profile).profile.limits);
function settleLeftover(instance) {
  const path = join(instance, LEFTOVER);
  if (!exists(path)) return null;
  if (confirmedLeftover(instance, currentMode(instance).profile, readJSON(path))) {
    renameSync(path, join(instance, MODE_FILE));
    return `${LEFTOVER} held the change of limits the last LIMITS CHANGED line of ${LEDGER} confirmed; its rename was finished`;
  }
  rmSync(path, { force: true });
  return `${LEFTOVER}, left by a change of limits that did not finish and that no line of ${LEDGER} confirmed, was removed; nothing of it was applied`;
}
const limitsRefusal = error => ({ errors: [{ code: error instanceof Refusal ? error.code : 'LIMITS_REFUSED', field: 'limits', reason: error instanceof Refusal ? error.message : 'The limits could not be changed' }] });
function planLimits({ teamRoot, instanceRoot, limits }) {
  let leftover = null;
  const no = reason => { throw new Refusal('LIMITS_REFUSED', leftover ? `${reason}. ${leftover}` : reason); }, checked = (value, reason, form) => { try { return limitsOf({ limits: value }, form); } catch (error) { return no(`${reason}: ${error.message}`); } };
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { no(`The two-root layout is required (${error.message})`); }
  if (!instance) no('An instance root is required');
  if (exists(join(instance, JOURNAL))) no('A switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
  const live = currentMode(instance);
  if (live.name !== 'router-worker') no('The team is not in Router/Worker mode; limits are set with the switch');
  if (inReview(instance)) no(IN_REVIEW);
  // The plan is made from the limits in force once a leftover is settled, as the change will settle it.
  const { left, finishing, profile } = inForce(instance, live.profile);
  if (left !== undefined) leftover = finishing ? `${LEFTOVER} holds the change of limits the last LIMITS CHANGED line of ${LEDGER} confirmed: its limits are shown under "from", and its rename is finished when this change is confirmed at a terminal`
    : `${LEFTOVER}, left by a change of limits that did not finish and that no line of ${LEDGER} confirmed, is removed when this change is confirmed at a terminal; nothing of it is applied`;
  const stored = profile.limits;
  if (!stored || typeof stored !== 'object' || missingLimits(stored).some(key => !LATER_LIMITS.includes(key))) no('profiles/team-mode.json does not hold the limits of this team');
  // What is stored, so that a limit it lacks is shown, and confirmed, as a change.
  checked(stored, 'The limits in profiles/team-mode.json are not valid');
  const from = inTeam(stored);
  if (!limits || typeof limits !== 'object') no('The limits to change are required: {"outputAllowanceBySize": {"S": 30000}}');
  checked(limits, 'The limits given are not valid', { partial: true });
  const to = checked(over(from, sized(limits)), 'The limits would not be coherent'), changed = Object.keys(to).filter(key => JSON.stringify(to[key]) !== JSON.stringify(from[key]));
  // Limits no ledger line binds (edited by hand, or live before lines carried a digest) are re-confirmed as they stand.
  const bound = boundLimits(instance) === digest(stored);
  if (!changed.length && bound && left === undefined) no('These are the limits the team already has');
  const productRoot = live.profile.spec?.project?.productRoot;
  if (typeof productRoot !== 'string' || readLease({ productRoot }).status !== 'free') no('A batch holds the lock on the product repository, or its state cannot be read; close the batch first');
  return { instance, profile, productRoot, changed, leftover, body: { schemaVersion: 1, stage: 'limits-proposed', from, to,
    ...(bound ? {} : { unbound: 'No line of pm-decisions.md binds the limits in profiles/team-mode.json: they were edited by hand, or the team went live before limits were bound. Confirming binds the limits shown under "to".' }) } };
}

export function proposeLimits(options) {
  try { const { body, leftover } = planLimits(options); return { ...body, digest: digest(body), ...(leftover ? { leftover } : {}) }; } catch (error) { return limitsRefusal(error); }
}

export function changeLimits({ confirm, atTerminal, ...options }) {
  let lock = null, productRoot;
  try {
    const { instance, profile, changed, body, ...planned } = planLimits(options); productRoot = planned.productRoot;
    if (confirm !== digest(body)) throw new Refusal('LIMITS_NOT_CONFIRMED', 'A change of limits is confirmed by the digest of its proposal; this digest is not the current proposal');
    if (!byPerson(atTerminal)) throw new Refusal('LIMITS_NOT_CONFIRMED', `A change of limits ${NOT_BY_PERSON} limits`);
    // No batch and no switch can start while the profile is written.
    lock = acquireLease({ teamRoot: instance, productRoot, command: true });
    if (lock.errors) { lock = null; throw new Refusal('LIMITS_REFUSED', 'The lock on the product repository could not be taken; a batch may have started'); }
    const leftover = settleLeftover(instance);
    // A team that went live before the command list existed has a boundary without one, which does not judge its workers' shell.
    // It is closed before the limits are written: a closed boundary is right under the old limits too, so a failure here leaves both files consistent.
    const boundary = readBoundary(instance);
    if (boundary && Object.values(boundary.wrappers).some(entry => !Array.isArray(entry.commands))) closeBoundary({ teamRoot: instance });
    const path = join(instance, MODE_FILE), at = new Date().toISOString();
    writeFileSync(`${path}.tmp`, JSON.stringify({ ...profile, limits: body.to }, null, 2) + '\n', { flag: 'wx' });
    // The ledger line comes first: a change is never in force without its line.
    try {
      appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} LIMITS CHANGED: ${changed.length ? changed.map(key => `${key} ${JSON.stringify(body.from[key]) ?? 'unset'} -> ${JSON.stringify(body.to[key])}`).join(', ') : 'none, the limits in force re-confirmed as they stand'}; proposal ${confirm} was confirmed ${AT_TERMINAL}; limits ${digest(body.to)}.\n`);
      renameSync(`${path}.tmp`, path);
    } catch (error) { rmSync(`${path}.tmp`, { force: true }); throw error; }
    const record = { schemaVersion: 1, stage: 'limits-changed', limits: body.to, changed, changedAt: at };
    return { ...record, digest: digest(record), ...(leftover ? { leftover } : {}) };
  } catch (error) { return limitsRefusal(error); } finally { if (lock) releaseLease({ productRoot, lease: lock.lease.digest }); }
}
