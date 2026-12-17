import { readFileSync, writeFileSync, appendFileSync, rmSync, lstatSync, mkdirSync, mkdtempSync, renameSync, copyFileSync, realpathSync, readdirSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf, teamFile } from './roots.mjs';
import { git, gitRun, isRepositoryRoot, acquireLease, releaseLease, readLease, alive, commandRunning } from './lease.mjs';
import { freezeRun, launchScript, ENGINE } from './run-args.mjs';
import { TICKET_ID } from './ticket-id.mjs';
import { openBoundary, closeBoundary, readBoundary, quotable, stateOf, within, searchScriptOf, UNQUOTABLE } from './write-boundary.mjs';
import { observeIsolation } from './isolation.mjs';
import { limitsOf, COUNT_LIMITS, LATER_LIMITS, boundLimits, rosterWrapper, GATE_PATH_OFF } from './switch.mjs';
import { loadReview, isReviewListError, triggerChanges, recordFrozen } from './review-triggers.mjs';
import { blockedTickets, exhaustion, runSaid } from './escalations.mjs';
import { periodicDue, periodicDueReason, betweenOpen } from './review-periodic.mjs';
import { resumePathProblem, resumePlan, applyResume, revertResume } from './batch-resume.mjs';
import { checkOnlyFieldProblem, checkOnlySource } from './batch-check-only.mjs';
import { holdUnpassed, savedWhole, attributable, heldAt, BY_HAND, HELD } from './review-resolve.mjs';
import { earlierRuns } from './earlier-runs.mjs';
import { LEFT_COMMAND } from './batch-close.mjs';
import { leftAt, LEFT } from './batch-left.mjs';
import { loadPackages, isPackagesError, packagedTickets, packageOf, PACKAGES, PACKAGE_NAME } from './packages.mjs';
import { checkBase } from './baseline.mjs';
import { loadMethods, methodCatalog, selectMethods, MethodError } from './methods.mjs';
import { unusedSetup, setupDigest, setupProblem, usedLine, OWNER_COMMAND as SETUP_COMMAND } from './setup.mjs';
import { pinnedKit } from './smoke-evidence.mjs';
import { RULE_FILES, MAX_RULE_BYTES, markerLine } from './worker-rules.mjs';
import { reviewHistory, reviewEstimate } from './review-estimate.mjs';
import { undelivered } from './batch-deliver.mjs';
import { lessonsWellFormed, unindexedLessons, LESSONS_FILE, MAX_LESSONS } from './lessons.mjs';
import { readingsAtOpen } from './dispatch-reading.mjs';
import { lifecycleCounters, LIFECYCLE } from './lifecycle-counter.mjs';
import { originProblem, originDropped, originReason } from './scan-decisions.mjs';
import { planChecksOf } from './plan-checks.mjs';
import { readFirstProblem } from './read-first.mjs';

// ADR 0010, decisions 8 to 12: the one command a PM runs before a batch in a standing Router/Worker team.
// It builds the engine's inputs from the PM's tickets, checks the product repository, computes the ceiling,
// takes the lock and opens the write boundary. A refusal leaves the team and the product as they were.
export const BATCH_FILE = 'rw-batch.json', LAUNCH_FILE = 'rw-batch-launch.js', AFTER_FILE = 'rw-batch-after.json', PROGRESS_FILE = 'rw-batch-commits.json', RETURN_FILE = 'rw-batch-return.json', SETTLE_FILE = 'rw-batch-settlement.json', ARCHIVE = 'batches';
// What a batch leaves in the team's root, by the name it takes in the archive. The root is cleared in this
// order: the files that name the run go last, so a clearing that died is finished by the next commit.
export const REVIEW_FILE = reviewer => `rw-batch-review-${reviewer}.json`, VERDICTS_FILE = 'rw-batch-reviews.json', RESOLUTION_FILE = 'rw-batch-resolution.json';
export const RECORDS = { 'resolution.json': RESOLUTION_FILE, 'review-security.json': REVIEW_FILE('security'), 'review-architect.json': REVIEW_FILE('architect'), 'reviews.json': VERDICTS_FILE, 'launch.js': LAUNCH_FILE, 'return.json': RETURN_FILE, 'settlement.json': SETTLE_FILE, 'batch.json': BATCH_FILE, 'after.json': AFTER_FILE, 'commits.json': PROGRESS_FILE };
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export { TICKET_ID };
const SHA = /^[a-f0-9]{40}$/;
// Line and paragraph separators break a line too; bidi controls make a ledger line read other than it is.
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
export const oneLine = text => typeof text === 'string' && text.length > 0 && text.length <= 200 && text === text.trim() && !text.match(UNSAFE);
// A hook a batch planted runs at the PM's next commit, the kit's or one by hand.
export const HOOKS_FIRST = 'A commit by hand runs the repository\'s commit hooks as you: inspect the folder Git runs them from (git rev-parse --git-path hooks, git config core.hooksPath) and remove every hook the batch added or changed, before any commit by hand';
export const HOOKS_MOVED = `The repository's commit hooks were changed or moved since the batch opened. ${HOOKS_FIRST}`;
const MODE_FILE = 'profiles/team-mode.json', JOURNAL = 'holiday/.switch-in-progress.json', LEDGER = 'pm-decisions.md';
const IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'];
const TICKET_FIELDS = ['id', 'title', 'goal', 'acceptance', 'paths', 'estimate'], TICKET_OPTIONAL = ['expectedPaths', 'commitMessage', 'dependsOn', 'sharedPaths', 'riskFlags', 'moves', 'deletes', 'resume', 'checkOnly', 'continues', 'replan', 'verificationCommands', 'package', 'methods', 'setupCommands', 'lessons', 'origin', 'readFirst'], BATCH_FIELDS = ['tickets', 'verificationCommands', 'sensitivePaths'];
// The compiler's estimate is input-side; outputTokens is the PM's estimate in the unit the engine's gate meters.
const INPUT_ESTIMATE = ['execTokens', 'checkTokens', 'reworkTokens'], ESTIMATE = [...INPUT_ESTIMATE, 'outputTokens'], MAX_PATHS = 100, MAX_FLAGS = 10;
// ADR 0010, amendment of 2026-11-27: what the PM writes for a ticket that runs again.
const REPLAN = ['cause', 'feasible', 'change'];
const STOP = ['Owner stop', 'Required scope or permission change', 'Missing verification environment'];
// What a standing team accepts by decision: no sandbox is required, and Git-ignored build output is tolerated.
const STANDING = ['BASH_NOT_SANDBOXED', 'IGNORED_PATHS_PRESENT'];
// Never a ticket's to write: Git's own files run code at the PM's next commit, and .claude holds agents and hooks.
const RESERVED = ['.git', '.claude'];
const reserved = path => { const parts = path.toLowerCase().split('/'); return RESERVED.includes(parts[0]) || parts.includes('.git'); };

class Refusal extends Error { constructor(reason, code = 'BATCH_REFUSED') { super(reason); this.code = code; } }
const need = (condition, reason, code) => { if (!condition) throw new Refusal(reason, code); };
const refuse = (reason, code = 'BATCH_REFUSED') => ({ errors: [{ code, field: 'batch', reason }] });
// A token limit proposed to the owner from what a batch used: a quarter more, rounded up to the next thousand above.
export const proposedTokens = observed => (Math.floor(observed * 5 / 4000) + 1) * 1000;
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const ref = (id, value) => ({ id, digest: digest(value) });
// A settlement, or a mark of not metered, of that run, sealed as settle writes it.
export const settles = (record, id) => ['batch-settled', 'batch-not-metered'].includes(record?.stage) && record.runId === id && (({ digest: sealed, ...body }) => sealed === digest(body))(record);
// Compared without case: on a case-insensitive file system src/A.js and src/a.js are one file. Only for whether two claims meet;
// whether a path lies inside a ticket's grant is `within`, exact, as after and the hook judge it.
export const covers = (grant, other) => { const [g, o] = [grant.toLowerCase(), other.toLowerCase()]; return g.endsWith('/**') ? o === g || o.startsWith(g.slice(0, -2)) : o === g; };
export const overlap = (a, b) => covers(a, b) || covers(b, a);
// A sensitive entry written as a bare folder guards everything under it.
export const guards = (guarded, path) => overlap(path, guarded) || (!guarded.endsWith('/**') && overlap(path, `${guarded}/**`));
// ADR 0011, decision 6: why a ticket is always reviewed by Security. Decision 12 bounds the worker by `paths`,
// so the sensitive paths are judged against `paths`, not against the plan. An origin sends it to the Architect (scan-decisions.mjs).
const declaredOf = (ticket, sensitivePaths) => [...(ticket.riskFlags ?? []).map(flag => `riskFlag:${flag}`), ...(ticket.setupCommands ? ['setup'] : []),
  ...sensitivePaths.filter(guarded => ticket.paths.some(path => guards(guarded, path))).map(guarded => `sensitivePath:${guarded}`), ...(ticket.origin ? [originReason(ticket.origin)] : [])];
export const plain = text => String(text).replace(UNSAFE, '?');
const strings = (value, min = 1) => Array.isArray(value) && value.length >= min && value.every(entry => typeof entry === 'string' && entry);

// The branches a batch never works on: every remote's default, the configured default, and the usual names.
export function defaultBranches(product) {
  const remotes = (git(product, 'for-each-ref', '--format=%(symref:short)', 'refs/remotes/*/HEAD') ?? '').split('\n').filter(Boolean).map(name => name.split('/').slice(1).join('/'));
  return [...new Set([...remotes, git(product, 'config', '--get', 'init.defaultBranch')?.trim(), 'main', 'master'].filter(Boolean))];
}
// Every path the work tree holds beyond HEAD, both sides of a rename, exactly as Git names them.
export function changedPaths(product) {
  const status = git(product, 'status', '--porcelain', '-z', '--untracked-files=all');
  need(status !== null, 'The state of the product repository cannot be read');
  const fields = status.split('\0').filter(Boolean), paths = [];
  for (let i = 0; i < fields.length; i++) { paths.push(fields[i].slice(3)); if (/^[RC]/.test(fields[i]) || /^.[RC]/.test(fields[i])) paths.push(fields[++i]); }
  return [...new Set(paths)].sort();
}

// The repository's commit hooks: the folder Git runs them from, with links resolved, the paths inside the
// product a ticket must not write (the folder, and its parent when it is husky's `_` stub folder), and a
// digest of its files. Workers run as the PM's user: this finds a hook that was written or moved during a
// batch; it cannot find a hook that calls a script the worker edited.
export function hooksOf(product) {
  // Git itself says where it runs hooks from: the configured path, or the repository's own folder, also for a linked work tree.
  const configured = git(product, 'config', '--get', 'core.hooksPath')?.trim(), named = git(product, 'rev-parse', '--git-path', 'hooks')?.trim();
  let folder = named ? resolve(product, named) : null;
  try { folder = folder && realpathSync(folder); } catch { /* a folder that does not exist holds no hook */ }
  const inside = path => { const rel = relative(product, path); return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : null; };
  const guarded = folder ? [inside(folder), folder.endsWith(`${sep}_`) ? inside(resolve(folder, '..')) : null, configured && !isAbsolute(configured) ? configured.replace(/\/+$/, '') : null].filter(Boolean) : [];
  let files = [];
  try { files = readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() || entry.isSymbolicLink()).map(entry => { try { return [entry.name, bytesDigest(readFileSync(join(folder, entry.name)))]; } catch { return [entry.name, null]; } }).sort(([a], [b]) => a.localeCompare(b)); } catch { /* no folder */ }
  return { configured: configured || null, guarded: [...new Set(guarded.filter(path => !path.startsWith('.git/') && path !== '.git'))], digest: digest({ configured: configured || null, files }) };
}
// The content of each path as it stands: a digest for a file, null for anything else.
export const contentOf = (product, paths) => Object.fromEntries(paths.map(path => {
  const stat = lstatSync(join(product, path), { throwIfNoEntry: false });
  return [path, stat?.isFile() ? bytesDigest(readFileSync(join(product, path))) : null];
}));
// What Git would record for each path: "<mode> <object id>", or null for a path it would not hold. `oidAt`: the field of the object id.
const entryLines = (text, oidAt) => Object.fromEntries(text.split('\0').filter(Boolean).map(line => { const tab = line.indexOf('\t'), fields = line.slice(0, tab).split(' '); return [line.slice(tab + 1), `${fields[0]} ${fields[oidAt]}`]; }));
const pick = (paths, found) => Object.fromEntries(paths.map(path => [path, found[path] ?? null]));
// Of the work tree, read by Git itself through an index of its own over `head`, so core.fileMode, core.symlinks and clean filters apply.
export function entriesOf(product, head, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-entries-')), env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    // The whole index is listed and the paths picked from it: ls-files takes paths as arguments only, and a ticket may change more than a command line holds.
    const listed = () => gitRun(product, ['ls-files', '-s', '-z'], { env }), read = gitRun(product, ['read-tree', head], { env }), known = listed();
    // A path neither in the work tree nor in `head` matches nothing, which add refuses. The listing is parsed once, at the first missing path.
    let inHead = null;
    const addable = paths.filter(path => lstatSync(join(product, path), { throwIfNoEntry: false }) || Object.hasOwn(inHead ??= entryLines(known.stdout ?? '', 1), path));
    const added = addable.length ? gitRun(product, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: addable.join('\0') }) : { status: 0 }, now = listed();
    need([read, known, added, now].every(step => step.status === 0 && !step.error), `What Git would record for ${paths.slice(0, 5).map(plain).join(', ')} could not be read`);
    return pick(paths, entryLines(now.stdout, 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// Of a commit's tree.
export function treeEntriesOf(product, sha, paths) {
  const listed = gitRun(product, ['ls-tree', '-r', '-z', sha]);
  need(listed.status === 0 && !listed.error, `The tree of commit ${plain(sha).slice(0, 8)} could not be read`);
  return pick(paths, entryLines(listed.stdout, 2));
}
// The records of a batch leave the team's root in one move, so a batch is either open or archived.
export function archiveBatch(instance, runId, records, sources) {
  const final = join(instance, ARCHIVE, runId), staging = join(instance, ARCHIVE, `.${runId}.tmp`);
  rmSync(staging, { recursive: true, force: true }); mkdirSync(staging, { recursive: true });
  for (const [name, record] of Object.entries(records)) writeFileSync(join(staging, name), JSON.stringify(record, null, 2) + '\n');
  for (const [name, file] of Object.entries(sources)) if (exists(join(instance, file))) copyFileSync(join(instance, file), join(staging, name));
  renameSync(staging, final);
  for (const file of Object.values(sources)) rmSync(join(instance, file), { recursive: true, force: true });
}

function checkProduct(product, startAsIs) {
  need(isRepositoryRoot(product), 'The product root is not the top of its own Git repository');
  const head = git(product, 'rev-parse', 'HEAD')?.trim(), branch = git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim();
  need(head, 'The product repository has no commit to start from');
  need(branch, 'The product repository is not on a branch; a batch works on a working branch');
  need(!defaultBranches(product).includes(branch), `The product repository is on its default branch (${branch}); create a working branch first`);
  const gitDir = git(product, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
  need(gitDir && !busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
  const changed = changedPaths(product);
  need(!changed.length || startAsIs, `The product repository has uncommitted changes (${changed.slice(0, 10).join(', ')}${changed.length > 10 ? ', ...' : ''}); commit or discard them, or start as is`);
  return { head, branch, preexisting: changed };
}

// `known` holds the ids of the tickets of archived batches.
function checkBatch(batch, known, choices) {
  need(batch && typeof batch === 'object' && !Array.isArray(batch) && BATCH_FIELDS.every(key => Object.hasOwn(batch, key))
    && Object.keys(batch).every(key => [...BATCH_FIELDS, 'nextLifecycleNumber', 'runId', 'date'].includes(key)), `The batch must carry ${BATCH_FIELDS.join(', ')} and optionally nextLifecycleNumber, runId, date`);
  need(Array.isArray(batch.tickets) && batch.tickets.length >= 1 && batch.tickets.length <= MAX_PATHS, `The batch must list 1 to ${MAX_PATHS} tickets`);
  need(strings(batch.sensitivePaths) && batch.sensitivePaths.length <= MAX_PATHS, `sensitivePaths must list 1 to ${MAX_PATHS} paths; a ticket that can write one is always reviewed by Security`);
  need(strings(batch.verificationCommands) && batch.verificationCommands.length <= MAX_PATHS, `verificationCommands must list 1 to ${MAX_PATHS} commands`);
  const ids = new Set();
  batch.tickets.forEach((ticket, i) => {
    need(ticket && typeof ticket === 'object' && !Array.isArray(ticket), `Ticket ${i + 1} is not an object`);
    const missing = TICKET_FIELDS.filter(key => ticket[key] === undefined || ticket[key] === null || ticket[key] === '' || (Array.isArray(ticket[key]) && !ticket[key].length));
    need(!missing.length, `Ticket ${ticket.id ?? i + 1} is incomplete: ${missing.join(', ')} missing`);
    need(typeof ticket.id === 'string' && TICKET_ID.test(ticket.id), `Ticket ${i + 1}: the id must be 1 to 40 letters, digits, dots, dashes, underscores or '#', as the tracker writes it ("TRK#12"), not starting with a dot or dash`);
    need(!ids.has(ticket.id.toLowerCase()), `Ticket ${ticket.id} appears twice`); ids.add(ticket.id.toLowerCase());
    need(Object.keys(ticket).every(key => [...TICKET_FIELDS, ...TICKET_OPTIONAL].includes(key)), `Ticket ${ticket.id} carries a field the batch does not know`);
    for (const key of ['title', ...(ticket.commitMessage === undefined ? [] : ['commitMessage'])])
      need(oneLine(ticket[key]), `Ticket ${ticket.id}: ${key} must be one line of at most 200 characters, with no space at either end`);
    need(strings(ticket.paths), `Ticket ${ticket.id}: paths must be a list of files or folder grants ("src/x.ts", "src/list/**")`);
    need(ticket.estimate && typeof ticket.estimate === 'object' && Object.keys(ticket.estimate).sort().join() === [...ESTIMATE].sort().join(), `Ticket ${ticket.id}: the estimate must carry exactly ${ESTIMATE.join(', ')}`);
    need(Number.isSafeInteger(ticket.estimate.outputTokens) && ticket.estimate.outputTokens > 0, `Ticket ${ticket.id}: estimate.outputTokens must be a whole number above 0: the output tokens of its exec and check together, thinking included`);
    const claimed = ticket.paths.filter(reserved);
    need(!claimed.length, `Ticket ${ticket.id} claims ${claimed.join(', ')}; no ticket writes under ${RESERVED.join(' or ')}`);
    checkFiles(ticket);
    need(ticket.verificationCommands === undefined || (strings(ticket.verificationCommands) && ticket.verificationCommands.every(command => batch.verificationCommands.includes(command))
      && new Set(ticket.verificationCommands).size === ticket.verificationCommands.length),
      `Ticket ${ticket.id}: verificationCommands must list 1 or more of the batch's verification commands, each once; its workers run only those. A command the batch does not list is added to the batch's verificationCommands first`);
    need(ticket.package === undefined || (typeof ticket.package === 'string' && PACKAGE_NAME.test(ticket.package)), `Ticket ${ticket.id}: package must name a package of profiles/packages.json`);
    checkMethods(ticket, choices);
    const resumeProblem = resumePathProblem(ticket) ?? checkOnlyFieldProblem(ticket) ?? readFirstProblem(ticket);
    need(!resumeProblem, resumeProblem);
    need(ticket.continues === undefined || (typeof ticket.continues === 'string' && TICKET_ID.test(ticket.continues) && ticket.continues.toLowerCase() !== ticket.id.toLowerCase()),
      `Ticket ${ticket.id}: continues must name the id of the earlier ticket whose work this one takes up, not its own`);
    need(ticket.replan === undefined || (ticket.replan && typeof ticket.replan === 'object' && !Array.isArray(ticket.replan) && Object.keys(ticket.replan).sort().join() === [...REPLAN].sort().join() && REPLAN.every(key => oneLine(ticket.replan[key]))),
      `Ticket ${ticket.id}: replan must carry exactly cause, feasible and change, each one line of at most 200 characters, with no space at either end`);
    need(ticket.riskFlags === undefined || (strings(ticket.riskFlags) && ticket.riskFlags.length <= MAX_FLAGS && ticket.riskFlags.every(flag => TICKET_ID.test(flag))
      && new Set(ticket.riskFlags.map(flag => flag.toLowerCase())).size === ticket.riskFlags.length),
      `Ticket ${ticket.id}: riskFlags must list 1 to ${MAX_FLAGS} plain names ("auth", "payments"), each named once`);
    need(ticket.setupCommands === undefined || !setupProblem(ticket.setupCommands), `Ticket ${ticket.id}: ${setupProblem(ticket.setupCommands)}`);
    need(ticket.lessons === undefined || lessonsWellFormed(ticket.lessons), `Ticket ${ticket.id}: lessons must list 1 to ${MAX_LESSONS} lesson ids as ${LESSONS_FILE} writes them ("L07"), each named once`);
    const files = ticket.paths.filter(path => !path.endsWith('/**'));
    need(ticket.expectedPaths === undefined ? files.length > 0 : strings(ticket.expectedPaths), `Ticket ${ticket.id} grants only folders; add "expectedPaths" with at least one file the worker is expected to touch`);
    need(ticket.sharedPaths === undefined || (strings(ticket.sharedPaths) && ticket.sharedPaths.every(path => !path.includes('*') && files.includes(path)) && new Set(ticket.sharedPaths).size === ticket.sharedPaths.length),
      `Ticket ${ticket.id}: sharedPaths must list exact files of its own paths, each once, no folder grant: each a file that an earlier ticket of the batch, which this one depends on, also claims`);
    if (ticket.dependsOn === undefined) return;
    need(Array.isArray(ticket.dependsOn) && ticket.dependsOn.length <= MAX_PATHS && ticket.dependsOn.every(id => typeof id === 'string' && TICKET_ID.test(id)) && new Set(ticket.dependsOn.map(id => id.toLowerCase())).size === ticket.dependsOn.length,
      `Ticket ${ticket.id}: dependsOn must be a list of ticket ids, each named once`);
    // The tickets of a batch run in order: a ticket can wait only on one that runs before it.
    const later = ticket.dependsOn.find(id => batch.tickets.slice(i).some(other => String(other?.id).toLowerCase() === id.toLowerCase()));
    need(!later, `Ticket ${ticket.id} depends on ${later}, which does not run before it in this batch`);
    const unknown = ticket.dependsOn.find(id => !ids.has(id.toLowerCase()) && !known.has(id.toLowerCase()));
    need(!unknown, `Ticket ${ticket.id} depends on ${unknown}, which is not a ticket of this batch or of an archived batch`);
  });
  // A shared file has one owner and one follower: a third claim would leave no order to commit it in.
  for (const ticket of batch.tickets) for (const path of ticket.sharedPaths ?? []) {
    const owners = batch.tickets.filter(other => other !== ticket && other.paths.some(entry => overlap(entry, path)));
    need(owners.length, `Ticket ${ticket.id} shares ${path}, which no other ticket of the batch claims; leave it out of sharedPaths`);
    need(owners.length === 1, `${path} is claimed by ${[ticket, ...owners].map(entry => entry.id).join(', ')}: a file is shared by two tickets at most, the earlier one that claims it and one that depends on it; split the batch`);
    need(![ticket, owners[0]].some(entry => named(entry).some(other => fold(other) === fold(path))), `Ticket ${ticket.id} shares ${path}, which ${[ticket, owners[0]].find(entry => named(entry).some(other => fold(other) === fold(path)))?.id} moves or deletes; a shared file is edited, never moved or deleted`);
  }
  // Decision 8: two tickets may not claim the same file, so each can be committed on its own; a file the later one shares is
  // committed with it, after the earlier one's commit.
  for (let i = 0; i < batch.tickets.length; i++) for (let j = i + 1; j < batch.tickets.length; j++) {
    const a = batch.tickets[i], b = batch.tickets[j], met = a.paths.flatMap(path => b.paths.filter(other => overlap(path, other)).map(other => [path, other]));
    const backwards = met.find(([path]) => (a.sharedPaths ?? []).includes(path));
    need(!backwards, `Ticket ${a.id} shares ${backwards?.[0]}, which ${b.id} claims, but ${b.id} runs after it: the ticket that shares a file comes after the one that claims it, and depends on it`);
    const shared = met.filter(([, other]) => (b.sharedPaths ?? []).includes(other)).map(([, other]) => other), unshared = met.filter(([, other]) => !shared.includes(other)).map(([path]) => path);
    need(!unshared.length, `Tickets ${a.id} and ${b.id} claim the same file (${unshared.slice(0, 5).join(', ')}); put them in different batches, make one ticket of them, or let the later one depend on the earlier and list the file in its sharedPaths`);
    if (!shared.length) continue;
    need((b.dependsOn ?? []).some(id => id.toLowerCase() === a.id.toLowerCase()), `Ticket ${b.id} shares ${shared[0]} with ${a.id}, but does not list ${a.id} in dependsOn: a shared file is edited by its owner first`);
    const other = shared.find(path => !within(path, a.paths));
    need(!other, `Ticket ${a.id} claims ${other} only in another case; write it in both tickets as ${b.id} shares it`);
  }
  const all = new Set(batch.tickets.flatMap(ticket => ticket.paths));
  need(all.size <= MAX_PATHS, `The tickets of one batch may claim at most ${MAX_PATHS} paths in all (${all.size} given); use folder grants or a smaller batch`);
  // The owner confirms each setup command for one ticket: the same command handed to two tickets would run twice.
  const setup = batch.tickets.flatMap(ticket => (ticket.setupCommands ?? []).map(command => ({ id: ticket.id, command })));
  const twice = setup.find((entry, i) => setup.findIndex(other => other.command === entry.command) !== i);
  need(!twice, `Ticket ${twice?.id}: the setup command ${plain(twice?.command)} is another ticket's setup command too; give each setup command to one ticket`);
  const handled = batch.tickets.reduce((count, ticket) => count + (ticket.moves?.length ?? 0) + (ticket.deletes?.length ?? 0), 0);
  need(handled <= MAX_PATHS, `The tickets of one batch may move or delete at most ${MAX_PATHS} files in all (${handled} given); use a smaller batch`);
  // The commands run one after another: a path one of them creates or removes could redirect another that runs under it.
  const declared = batch.tickets.flatMap(ticket => named(ticket).map(path => ({ id: ticket.id, path, key: fold(path) })));
  for (const inner of declared) {
    const outer = declared.find(other => inner.key.startsWith(`${other.key}/`));
    need(!outer, `Ticket ${inner.id} names ${inner.path} in its moves or deletes, under ${outer?.path}, which ticket ${outer?.id} names too: no path a batch moves or deletes lies under another. Put them in different batches`);
  }
}

// The kit's methods a batch can inject, by duty: each id of the verified catalog under each duty it allows in this mode.
function methodChoices(bundle) {
  const choices = {};
  for (const method of methodCatalog(bundle).methods.filter(method => method.allowedModes.includes('router-worker')))
    for (const duty of method.allowedDuties) choices[duty] = [...(choices[duty] ?? []), method.id];
  return choices;
}
// Required, so a skipped selection is refused rather than silent; "none" is as valid as an id and needs no reason.
function checkMethods(ticket, choices) {
  const duties = Object.keys(choices).sort(), chosen = ticket.methods;
  need(chosen && typeof chosen === 'object' && !Array.isArray(chosen) && Object.keys(chosen).sort().join() === duties.join()
    && duties.every(duty => chosen[duty] === 'none' || choices[duty].includes(chosen[duty])),
  `Ticket ${ticket.id}: methods must name, for each duty that has a kit method, one method id or "none": {${duties.map(duty => `"${duty}": ${[...choices[duty], 'none'].map(id => `"${id}"`).join(' | ')}`).join(', ')}}. "none" needs no reason`);
}
const selected = (ticket, duty) => ticket.methods[duty] && ticket.methods[duty] !== 'none' ? [ticket.methods[duty]] : [];

// ADR 0010, amendment of 2026-11-24: the files a ticket moves or deletes with Git. Each is one literal path inside
// its grant, written into a quoted shell command, and named once.
const literal = path => typeof path === 'string' && path.length <= 512 && quotable(path) && !path.match(UNSAFE) && !/[*?[\]{}:]/.test(path) && path === path.normalize('NFC') && path.split('/').every(part => part && part !== '.' && part !== '..' && part === part.trim());
// One file on a case-insensitive file system that does not tell composed from decomposed Unicode, as APFS.
const fold = path => path.normalize('NFC').toLowerCase();
const isMove = move => move && typeof move === 'object' && !Array.isArray(move) && Object.keys(move).sort().join() === 'from,to';
const named = ticket => [...(ticket.moves ?? []).flatMap(move => [move.from, move.to]), ...(ticket.deletes ?? [])];
function checkFiles(ticket) {
  // An empty list declares nothing, as an absent one.
  need(ticket.moves === undefined || (Array.isArray(ticket.moves) && ticket.moves.length <= MAX_PATHS && ticket.moves.every(isMove)),
    `Ticket ${ticket.id}: moves must list at most ${MAX_PATHS} moves, each { "from": "<file>", "to": "<file>" }`);
  need(ticket.deletes === undefined || (Array.isArray(ticket.deletes) && ticket.deletes.length <= MAX_PATHS), `Ticket ${ticket.id}: deletes must list at most ${MAX_PATHS} files`);
  const files = named(ticket), odd = files.filter(path => !literal(path));
  need(!odd.length, `Ticket ${ticket.id}: ${JSON.stringify(plain(String(odd[0])))} is not one plain file path a quoted shell command can hold (no folder grant, no "." or "..", none of " $ \` \\ ! * ? [ ] { } :, no control, bidirectional or zero-width character, written in composed Unicode (NFC))`);
  const kept = files.filter(reserved);
  need(!kept.length, `Ticket ${ticket.id} moves or deletes ${kept[0]}; no ticket writes under ${RESERVED.join(' or ')}`);
  const outside = files.filter(path => !within(path, ticket.paths)), grant = ticket.paths.find(entry => outside.length && covers(entry, outside[0]));
  need(!outside.length, grant ? `Ticket ${ticket.id} moves or deletes ${outside[0]}, which its paths grant only in another case (${grant}): write it as ${grant.endsWith('/**') ? grant.slice(0, -2) + outside[0].slice(grant.length - 2) : grant}`
    : `Ticket ${ticket.id} moves or deletes ${outside[0]}, outside its paths; add it to the ticket's paths`);
  const twice = files.find((path, i) => files.findIndex(other => fold(other) === fold(path)) !== i);
  need(twice === undefined, `Ticket ${ticket.id} names ${twice} twice in its moves and deletes`);
}
// A move lands where nothing is, in a real folder of the product: a link would carry the file out of it. The native
// real path gives the case the file system stores, and the Unicode form, which may not be the ticket's composed one.
function landsInside(productRoot, path) {
  let folder = dirname(join(productRoot, path));
  while (!exists(folder)) folder = dirname(folder);
  return lstatSync(folder).isDirectory() && realpathSync.native(folder).normalize('NFC') === folder.normalize('NFC');
}
// Each path and folder Git tracks, by its folded form, with the spellings Git has for it.
export function trackedSpellings(entries) {
  const spellings = new Map();
  for (const entry of entries) entry.split('/').forEach((_, i, parts) => { const prefix = parts.slice(0, i + 1).join('/'), key = fold(prefix); spellings.set(key, (spellings.get(key) ?? new Set()).add(prefix)); });
  return spellings;
}
// Whether the file system folds case is read from what it does: .GIT reaching the repository's .git.
function productListings(productRoot) {
  const listed = git(productRoot, 'ls-files', '-z');
  need(listed !== null, 'The index of the product repository cannot be read');
  const [lower, upper] = ['.git', '.GIT'].map(name => lstatSync(join(productRoot, name), { throwIfNoEntry: false }));
  return { tracked: trackedSpellings(listed.split('\0').filter(Boolean)), names: folder => { try { return readdirSync(join(productRoot, folder)); } catch { return null; } },
    foldsCase: Boolean(lower && upper && lower.dev === upper.dev && lower.ino === upper.ino) };
}
// How the product spells `path` (a file, or a folder grant's folder), and which listing gave it; null when it is spelled so.
// Git reports a path, and after judges it, as Git spells it: Git decides each part it tracks, the disk only a part Git does not
// know. An exact name wins; a name in another case is the same file only where the file system folds case.
export function spelledIn(path, { tracked, names, foldsCase }) {
  if (!foldsCase) return null;
  const parts = path.split('/'), real = [], by = new Set();
  for (const part of parts) {
    const folder = real.join('/'), under = folder ? `${folder}/` : '';
    const known = [...(tracked.get(fold(under + part)) ?? [])].filter(entry => entry.startsWith(under)).map(entry => entry.slice(under.length));
    const listing = known.length ? known : names(folder) ?? [], exact = known.length ? other => other === part : other => other.normalize('NFC') === part.normalize('NFC');
    const name = listing.some(exact) ? part : listing.find(other => fold(other) === fold(part));
    if (name === undefined) break;
    if (name !== part) by.add(known.length ? 'Git' : 'the file system');
    real.push(name);
  }
  const spelled = [...real, ...parts.slice(real.length)].join('/');
  return spelled === path ? null : { spelled, by: [...by].join(' and ') };
}
function checkSpelling(product, ticket) {
  for (const named of [...ticket.paths, ...(ticket.expectedPaths ?? []), ...(ticket.moves ?? []).flatMap(move => [move.from, move.to]), ...(ticket.deletes ?? [])]) {
    const path = named.endsWith('/**') ? named.slice(0, -3) : named, spelling = spelledIn(path, product);
    need(spelling === null, `Ticket ${ticket.id} names ${plain(named)}, which the product spells ${plain(spelling?.spelled + named.slice(path.length))} (as ${spelling?.by} ${spelling?.by.includes(' and ') ? 'have' : 'has'} it): write it so, or after would find the work outside the ticket`);
  }
}
// The mode HEAD records at each of these paths; a path it does not hold as a file or a link is not in the map.
function headModes(productRoot, paths) {
  const listed = git(productRoot, '--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', ...paths) ?? '';
  return new Map(listed.split('\0').filter(entry => /^\d{6} blob /.test(entry)).map(entry => [entry.slice(entry.indexOf('\t') + 1), entry.slice(0, 6)]));
}
// The paths whose index entry has assume-unchanged (a lowercase tag) or skip-worktree (S) set: git status is blind to them.
function hiddenFromGit(productRoot, paths) {
  const listed = git(productRoot, '--literal-pathspecs', 'ls-files', '-v', '-z', '--', ...paths);
  need(listed !== null, 'The index of the product repository cannot be read');
  return listed.split('\0').filter(entry => /^([a-z]|S) /.test(entry)).map(entry => entry.slice(2));
}
function checkFilesInProduct(productRoot, ticket) {
  const sources = [...(ticket.moves ?? []).map(move => move.from), ...(ticket.deletes ?? [])];
  if (!sources.length) return;
  const modes = headModes(productRoot, sources), untracked = sources.filter(path => !modes.has(path));
  need(!untracked.length, `Ticket ${ticket.id} moves or deletes ${plain(untracked[0])}, which is not a file tracked at the product's HEAD`);
  // A moved link could be reached through by a later path; git rm removes a link itself and never follows it.
  // The work tree is read too: the index can be told not to look at a path, which HEAD still records as a file.
  const linked = (ticket.moves ?? []).find(move => modes.get(move.from) === '120000' || lstatSync(join(productRoot, move.from), { throwIfNoEntry: false })?.isSymbolicLink());
  need(!linked, `Ticket ${ticket.id} moves ${plain(linked?.from)}, a symbolic link: a link is never moved in a batch, since a later path could reach through it out of the grant. Delete it, or move it outside a batch`);
  const hidden = hiddenFromGit(productRoot, named(ticket));
  need(!hidden.length, `Ticket ${ticket.id} moves or deletes ${plain(hidden[0])}, which Git is told not to look at (assume-unchanged or skip-worktree): what the work tree holds there is not what Git reports. Clear it with: git update-index --no-assume-unchanged --no-skip-worktree -- <path>`);
  const taken = (ticket.moves ?? []).map(move => move.to).filter(path => exists(join(productRoot, path)) || !landsInside(productRoot, path));
  need(!taken.length, `Ticket ${ticket.id} moves a file to ${plain(taken[0])}, which already exists or does not lie in a folder of the product (a link is not followed)`);
}
// The exact commands the exec worker may run for them. Git does not create the folder a file is moved into, and an
// earlier git rm of a folder's last file removes the folder: each move makes its folder at the moment it runs.
const gitCommandsOf = ticket => [
  ...(ticket.moves ?? []).map(({ from, to }) => { const folder = to.split('/').slice(0, -1).join('/'), mv = `git --literal-pathspecs mv -- "${from}" "${to}"`; return folder ? `mkdir -p -- "${folder}" && ${mv}` : mv; }),
  ...(ticket.deletes ?? []).map(path => `git --literal-pathspecs rm -q -- "${path}"`)];

// The compiler input of one ticket, built from what the PM wrote and what the team's mode profile holds.
function inputOf(ticket, { batch, profile, wrappers, product, productRoot, searchScript, limits, allPaths, gitCommands, resumedPaths, ranBefore, pkg, bundle, choices, rules }) {
  const staffing = profile.staffing, tools = staffing.exec.tools, repoId = profile.spec.project.slug;
  const amounts = Object.fromEntries(INPUT_ESTIMATE.map(key => [key, ticket.estimate[key]]));
  const policy = { schemaVersion: 2, mode: 'router-worker', approvalRef: ref('mode-switch', profile.confirmedProposal ?? profile.specDigest), stackRef: ref('team-spec', profile.spec),
    runtimeRef: ref('count-engine', 'run-n-rounds'), rosterRef: ref('worker-wrappers', wrappers),
    profiles: Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, { wrapper: wrappers[duty], permissionRef: ref(`${duty}-staffing`, staffing[duty]) }])),
    allowedWritePaths: allPaths, allowedTools: tools, sensitivePaths: batch.sensitivePaths, verificationCommands: batch.verificationCommands,
    maxBriefChars: 20000, budgetUnit: 'input+cache_creation', maxTicketBudget: limits.authorizationPerTicket, securityReview: 'standing-batch', productRoot, searchScript,
    methodAllowlist: Object.fromEntries(['exec', 'check', 'guard'].map(duty => [duty, choices[duty] ?? []])), workerRules: rules };
  return { schemaVersion: 2,
    ticket: { id: ticket.id, title: ticket.title, goal: ticket.goal, acceptance: ticket.acceptance, acceptanceRef: ref('acceptance', ticket.acceptance), isCodeShipping: true, deliveryRequired: false, riskFlags: ticket.riskFlags ?? [], ...(ticket.readFirst ? { readFirst: ticket.readFirst } : {}) },
    mandate: { ticketId: ticket.id, repoId, approvalRef: ref('batch-ticket', ticket), policyDigest: digest(policy), allowedWritePaths: ticket.paths, allowedTools: tools,
      budgetTokens: limits.authorizationPerTicket, stopConditions: STOP, ...(gitCommands.length ? { gitCommands } : {}), ...(resumedPaths ? { resumedPaths } : {}), ...(ranBefore ? { ranBefore } : {}), ...(ticket.verificationCommands ? { verificationCommands: ticket.verificationCommands } : {}),
      ...(ticket.setupCommands ? { setupCommands: ticket.setupCommands } : {}),
      ...(pkg ? { package: { name: pkg.name, dir: pkg.dir, interfaces: pkg.interfaces, ...(pkg.conventions ? { conventions: pkg.conventions } : {}) } } : {}) },
    proposal: { assignmentId: `${ticket.id}.exec.1`, checkAssignmentId: `${ticket.id}.check.1`, duty: 'exec', attempt: 1, sessionRef: null, continuationOf: null, methodIds: selected(ticket, 'exec'),
      selectionReason: 'Planned by the PM from the backlog', checkMethodIds: selected(ticket, 'check'), checkSelectionReason: selected(ticket, 'check').length ? 'Method selected by the PM in the batch file' : 'Planned by the PM from the backlog', expectedPaths: ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**')), requestedTools: tools,
      estimate: { ref: ref('pm-estimate', amounts), ...amounts } },
    catalog: methodCatalog(bundle), policy,
    baseline: { repoId, commit: product.head, candidateRef: ref('product-head', product.head) } };
}

// The rules files the workers follow, each found as a worker reads it (the team root first, then kit/), for the engine's
// arguments: a worker that skips its wrapper's reading list still has them. A batch whose workers would have none does not open.
// WORKER_RULES_MISSING: no file of the team's or the kit's own is at the path. WORKER_RULES_INVALID: the file's text cannot be frozen.
function workerRules(instance) {
  const kit = realpathSync(join(instance, 'kit'));
  return Object.fromEntries(Object.entries(RULE_FILES).map(([name, file]) => {
    // A link or a folder in the team root would let the kit's copy stand in for the team's file unnoticed.
    const own = lstatSync(join(instance, file), { throwIfNoEntry: false });
    need(!own || own.isFile(), `${file} in the team root is ${own?.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}; the workers of a batch get their rules from it, and a link is not followed. Nothing was started. Replace it with the file itself`, 'WORKER_RULES_MISSING');
    const at = teamFile(instance, file);
    need(at, `${file} is found neither in the team root nor under kit/ (a link is not followed); the workers of a batch get their rules from it, and a kit seed (.template.md) is not a stand-in. Nothing was started. Restore it from the team's history`, 'WORKER_RULES_MISSING');
    // lstat judges the last name of the path only: through a linked folder above it, a file outside the team would be frozen as the team's.
    const real = realpathSync(join(instance, at));
    need(real === join(at === file ? instance : kit, file), `${at} in the team root is reached through a symbolic link (it is ${real}); the workers of a batch get their rules from the team's own file or the kit's, and a link is not followed. Nothing was started. Replace the linked folder with the folder itself`, 'WORKER_RULES_MISSING');
    const bytes = readFileSync(join(instance, at));
    let text; try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { text = null; }
    need(text !== null && !text.includes('\0') && text.trim() && bytes.length <= MAX_RULE_BYTES, `${at} is empty, not UTF-8 text, or longer than ${MAX_RULE_BYTES} bytes (it holds ${bytes.length}); the workers of a batch get their rules from it whole. Nothing was started. Write the rules in it, within that size`, 'WORKER_RULES_INVALID');
    const marked = markerLine(text);
    need(!marked, `${at} line ${marked?.line} begins with "${marked?.mark}", as the lines do that mark where a worker's rules begin and end in its prompt; a worker could take the text after it for something other than this file. Nothing was started. Reword that line`, 'WORKER_RULES_INVALID');
    return [name, { path: at, digest: bytesDigest(bytes), text }];
  }));
}

// The team this command works on, or a refusal. Read again once the lock is held, so nothing changes under it.
function liveTeam(teamRoot, instanceRoot) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  const profile = readJSON(join(instance, MODE_FILE));
  need(profile?.mode === 'router-worker' && profile.status === 'live', 'The team is not live in Router/Worker mode');
  need(profile.dispatch === 'engine', 'This team is not set to run its batches through the count engine');
  // A team switched before the setting existed lacks it: off, the default. Anything else is a hand edit.
  need(profile.gatePath === undefined || profile.gatePath === false, `${MODE_FILE} sets gatePath to ${JSON.stringify(profile.gatePath)}; nothing was started. ${GATE_PATH_OFF}. Set it back to false; only the switch writes it`, 'GATE_PATH_REFUSED');
  need(!exists(join(instance, JOURNAL)), 'A mode switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
  const productRoot = profile.spec?.project?.productRoot;
  need(typeof productRoot === 'string', 'The mode profile does not name the product repository');
  let limits;
  try { limits = limitsOf({ limits: profile.limits }); } catch (error) { need(false, `The limits in ${MODE_FILE} are not valid (${error.message}); set them with: team-mode.mjs limits`); }
  const missing = COUNT_LIMITS.filter(key => !Object.hasOwn(profile.limits ?? {}, key));
  need(missing.every(key => LATER_LIMITS.includes(key)), `${MODE_FILE} does not hold the limits of this team`);
  // Every batch may need a review, so every batch needs the authorization of a reviewer call.
  need(!missing.length, `${MODE_FILE} does not hold ${missing.join(', ')}, added to the kit after this team went live. Only the owner decides the limits; nothing was started. The owner adds it at an interactive terminal with: team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} adds it at its default, or the value to set)`, 'LIMITS_NOT_BOUND');
  need(boundLimits(instance) === digest(profile.limits), `The limits in ${MODE_FILE} are not the limits the owner last confirmed: no line of ${LEDGER} binds them. They were edited by hand, or the team went live before limits were bound. Only the owner decides the limits; nothing was started. The owner confirms them at an interactive terminal with: team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} re-confirms them as they stand, or the limits to change)`, 'LIMITS_NOT_BOUND');
  return { instance, profile, productRoot, limits };
}

// ADR 0011, amendment of 2026-11-26: the commits on the branch since the end of the newest batch archived on it (its last
// kit commit, or its start when the kit committed nothing) were made outside the kit: every id, oldest first, and their
// `count`. When that end cannot be told, they are the commits of HEAD that no archived batch holds, and `reason` says why.
// `commits` is null, with a reason, when no batch was archived on the branch or Git cannot list them.
// `archived`: [{ id, record }], each archive's batch record as read, null when it cannot be read.
export const NO_BATCH_ON_BRANCH = 'No batch was archived on this branch';
const failedRun = run => plain(run.error ? (run.error.code === 'ETIMEDOUT' ? 'timed out' : run.error.code ?? run.error.message) : `exit ${run.status}: ${String(run.stderr ?? '').trim().split('\n')[0]}`).slice(0, 200);
function outsideCommits(instance, archived, productRoot, branch) {
  const placed = archived.map(({ id, record }) => {
    if (typeof record?.openedAt === 'string' && typeof record.branch === 'string' && SHA.test(record.productHead ?? '')) return { id, record, time: record.openedAt, branch: record.branch };
    // A batch record that cannot be read is placed by the other records of its archive: with no time it counts as the newest,
    // with no branch as one on this branch, since its own commits would otherwise be counted against an older batch.
    const at = name => readJSON(join(instance, ARCHIVE, id, name));
    return { id, record: null, time: [at('after.json')?.closedAt, at('abandoned.json')?.archivedAt, at('commit.json')?.committedAt].find(value => typeof value === 'string') ?? '\uffff',
      branch: [record?.branch, at('commit.json')?.branch].find(value => typeof value === 'string') ?? branch };
  }).filter(entry => entry.branch === branch).sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const last = placed.at(-1);
  if (!last) return { since: null, commits: null, reason: NO_BATCH_ON_BRANCH };
  const madeOf = id => [readJSON(join(instance, ARCHIVE, id, 'commit.json'))?.commits, readJSON(join(instance, ARCHIVE, id, 'commits.json'))?.commits].find(Array.isArray) ?? [];
  const list = (range, since, reason) => {
    const listed = gitRun(productRoot, ['rev-list', '--reverse', '--ignore-missing', '--stdin'], { timeout: 60000, input: range.join('\n') + '\n' });
    if (listed.status !== 0 || listed.error) return { since, commits: null, reason: `${reason ? `${reason}; ` : ''}Git could not list the commits made since (${failedRun(listed)})` };
    const ids = listed.stdout.split('\n').filter(Boolean);
    return { since, commits: ids, count: ids.length, ...(reason ? { reason } : {}) };
  };
  // Where the end is not known, every commit of HEAD that no archived batch holds is counted: a commit is never dropped.
  const unknownEnd = (since, reason) => list(['HEAD', ...new Set(archived.flatMap(({ id, record }) => [record?.productHead, ...madeOf(id).map(commit => commit?.sha)]).filter(sha => SHA.test(sha ?? '')).map(sha => `^${sha}`))],
    since, `${reason}; counted instead: every commit of HEAD that no archived batch holds`);
  if (!last.record) return unknownEnd({ runId: last.id, commit: null }, `The batch record of ${plain(last.id)}, the newest batch archived on this branch, cannot be read: where that batch ended is not known`);
  const made = madeOf(last.id).at(-1)?.sha;
  const since = { runId: last.id, commit: SHA.test(made ?? '') ? made : last.record.productHead }, end = `batch ${plain(last.id)} (${since.commit.slice(0, 8)})`;
  const ancestor = gitRun(productRoot, ['merge-base', '--is-ancestor', since.commit, 'HEAD'], { timeout: 60000 });
  if (ancestor.status === 1 && !ancestor.error) return unknownEnd(since, `The end of ${end} is not an ancestor of HEAD: the branch was rebuilt since`);
  if (ancestor.status !== 0 || ancestor.error) return unknownEnd(since, `Git could not tell whether the end of ${end} is an ancestor of HEAD (${failedRun(ancestor)})`);
  return list([`${since.commit}..HEAD`], since);
}
// The same, between batches, on the branch the product is on now.
export function outsideNow(instance, productRoot) {
  const branch = git(productRoot, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim();
  if (!branch) return { since: null, commits: null, reason: 'The product repository is not on a branch; check out its working branch' };
  let ids; try { ids = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name); } catch { ids = []; }
  return outsideCommits(instance, ids.map(id => ({ id, record: readJSON(join(instance, ARCHIVE, id, 'batch.json')) })), productRoot, branch);
}

// Where the PM reads why a ticket's earlier run was not committed.
const evidenceOf = (instance, { runId, ticket }) => [`${ARCHIVE}/${runId}/after.json (the status of ${ticket})`,
  ...(exists(join(instance, ARCHIVE, runId, 'return.json')) ? [`${ARCHIVE}/${runId}/return.json (the worker's and the checker's reports for ${ticket})`] : []),
  ...[leftAt(runId, ticket), heldAt(runId, ticket)].filter(path => exists(join(instance, path))).map(path => `${path} (the work it left)`)].join(', ');
// ADR 0010, amendment of 2026-11-27: a ticket that ran before and was not committed is replanned, not handed out again. One whose
// runs without a commit reached the cap goes to the owner; the others carry a replan unlike the one their latest run froze.
function checkRunsAgain(instance, tickets, ran) {
  tickets.forEach((ticket, i) => need(!ran[i].stranger, `Ticket ${ticket.id}: continues names ${plain(ran[i].stranger)}, and no archived batch holds a ticket of that id. Name the id of the earlier ticket as its batch filed it, or leave the field out`));
  const at = new Date().toISOString(), spent = tickets.map((ticket, i) => ({ ticket, runs: ran[i].every, entry: exhaustion({ instance, runs: ran[i].every, at }) })).filter(({ entry }) => entry);
  need(!spent.length, `${spent.map(({ ticket, runs }) => `Ticket ${ticket.id} ran ${runs.length} times by the engine without a commit: ${runs.map(run => runSaid({ ...run, as: ticket.id })).join(', ')}`).join('; ')}. The initial run and two retries are spent. Nothing was started. The kit raised ${[...new Set(spent.map(({ entry }) => entry.id))].join(', ')} for the owner: report it and replan without the ticket; a batch without it opens. The owner reviews it and lifts it at an interactive terminal with: team-mode.mjs acknowledge <escalation id> --instance <instance-root>; then it may be filed again with a replan`, 'TICKET_ATTEMPTS_EXHAUSTED');
  tickets.forEach((ticket, i) => {
    const { count, runs, replan } = ran[i], last = runs.at(-1);
    need(count || ticket.replan === undefined, `Ticket ${ticket.id} carries a replan, but it never ran before in a batch the kit did not commit; a replan answers an earlier run. Leave the field out`);
    if (!count) return;
    need(ticket.replan, `Ticket ${ticket.id} ran before and the kit did not commit it: ${count} earlier run(s), the latest in batch ${last.runId} as ${last.ticket} (${last.status}). A ticket that ran before, under its id, as the ticket it continues or as the one whose saved patch it resumes, is replanned, not handed out again. Read the evidence of that run: ${evidenceOf(instance, last)}. Decide whether it can be done, then add "replan": {"cause": "<why that run was not committed>", "feasible": "<why the ticket can be done as it is now written>", "change": "<what is different this time: the plan, the paths, the estimate, a split, a resumed patch>"}, each one line, and report it to the owner`);
    need(!replan || REPLAN.some(key => replan[key] !== ticket.replan[key]), `Ticket ${ticket.id}: its replan is the one batch ${last.runId} froze for it, and that run was not committed; a ticket is not handed out again unchanged. Read the evidence of that run (${evidenceOf(instance, last)}) and write what is different this time`);
  });
}

// ADR 0010, amendment of 2026-12-01: the setup commands of a batch run only on the owner's confirmation of exactly those
// commands, typed at a terminal and not yet used by a batch.
function setupConfirmation(instance, batch) {
  const setup = batch.tickets.filter(ticket => ticket.setupCommands);
  if (!setup.length) return null;
  const commands = setup.flatMap(ticket => ticket.setupCommands), proposal = unusedSetup(instance, commands);
  need(proposal, `The setup commands of ${setup.map(ticket => ticket.id).join(', ')} (${[...new Set(commands)].map(plain).join(' | ')}) have no confirmation by the owner that a batch has not used: a confirmation covers exactly its commands, for one batch. Nothing was started. The owner confirms them at an interactive terminal with: ${SETUP_COMMAND}`, 'SETUP_NOT_CONFIRMED');
  return { proposal, commandsDigest: setupDigest(commands), tickets: setup.map(ticket => ticket.id) };
}

// In a batch a worker's shell runs the commands the owner confirmed for the team, and no other.
function confirmedOnly(batch, limits) {
  const unconfirmed = batch.verificationCommands.filter(command => !limits.allowedCommands.includes(command));
  need(!unconfirmed.length, `These verification commands are not among the commands the owner confirmed for this team (${unconfirmed.slice(0, 5).map(plain).join(' | ')}); the workers could not run them. The owner adds them at an interactive terminal with: node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {"allowedCommands": [...]}, the whole list)`);
}

// A batch planned past the engine's stop line spends a run and leaves written work unchecked behind the gate.
function withinOutput(batch, limits) {
  const allowance = limits.outputAllowancePerTicket, share = limits.guardianOutputShare, owner = 'Raising a limit is the owner\'s decision, at an interactive terminal with team-mode.mjs limits, and not the default remedy';
  const over = batch.tickets.filter(ticket => ticket.estimate.outputTokens >= allowance);
  need(!over.length, `Ticket ${over[0]?.id} is estimated at ${over[0]?.estimate.outputTokens} output tokens, which reaches the output allowance per ticket of ${allowance}. Split it into smaller tickets, each estimated below ${allowance}: by document section or by component, with "dependsOn" to keep their order. ${owner}`, 'TICKET_OUTPUT_OVER_ALLOWANCE');
  const ceiling = batch.tickets.length * allowance + share, stopLine = Math.floor(ceiling * 4 / 5), total = batch.tickets.reduce((sum, ticket) => sum + ticket.estimate.outputTokens, 0);
  need(5 * (total + share) < 4 * ceiling, `The tickets are estimated at ${total} output tokens; with the Guardian's share of ${share} that is ${total + share}, which reaches the engine's stop line of ${stopLine} (80% of the ceiling of ${ceiling}), where it stops dispatching and a check of written work is refused. Move tickets to a later batch, or split them into smaller tickets with "dependsOn" to keep their order. ${owner}`, 'BATCH_OUTPUT_OVER_STOP_LINE');
}

// A reviewer call past its authorization is only found at settle, after the work: a batch whose flagged tickets are estimated
// to reach it is split before it runs. No review is lowered or skipped to make a batch fit.
function withinReview(batch, review, authorization, history) {
  const { over, ...estimate } = reviewEstimate({ review, tickets: batch.tickets.map(ticket => ({ id: ticket.id, paths: [...ticket.paths, ...(ticket.expectedPaths ?? [])], declared: declaredOf(ticket, batch.sensitivePaths) })), authorization, history });
  need(!over.length, `${over.map(entry => `${entry.said}, which reaches the authorization per reviewer call of ${authorization}. Move flagged tickets to a later batch: at most ${entry.fit} of them fit in one batch for ${entry.reviewer}`).join('; ')}. Nothing was started. Raising the authorization is the owner's decision, at an interactive terminal with team-mode.mjs limits, and not the default remedy`, 'REVIEW_OVER_AUTHORIZATION');
  return estimate;
}

export async function beforeBatch({ teamRoot, instanceRoot, batch, startAsIs = false, manifest, runner, canSleep }) {
  let lease = null, opened = false, instance, productRoot;
  const applied = [];
  try {
    let early;
    ({ instance, productRoot, limits: early } = liveTeam(teamRoot, instanceRoot));
    const asleep = canSleep?.();
    need(!asleep, asleep);
    need(!exists(join(instance, BATCH_FILE)) && !exists(join(instance, AFTER_FILE)), `A batch is already open (${BATCH_FILE}); close it with after and commit, or abort it, before starting another`);
    const standing = readBoundary(instance);
    need(!standing?.periodic || stateOf(standing) !== 'review', betweenOpen(standing?.runId));
    need(!standing || stateOf(standing) !== 'review', `Batch ${plain(standing?.runId ?? '(unnamed)')} is in review: no batch opens until its review is over. Brief each reviewer with: rw-batch.mjs review-brief --reviewer <reviewer> --instance <instance-root>; or abort it with: rw-batch.mjs abort --instance <instance-root>`);
    // ADR 0010, amendment of 2026-11-18: a batch that ran is settled, or marked as not metered, before the next one opens.
    let archives; try { archives = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); } catch (error) { need(error.code === 'ENOENT', `${ARCHIVE}/ cannot be listed (${error.code}): no archived batch could be checked. Nothing was started`); archives = []; }
    const unsettled = archives.filter(id => !id.startsWith('.') && exists(join(instance, ARCHIVE, id, 'after.json')) && !settles(readJSON(join(instance, ARCHIVE, id, 'settlement.json')), id)).sort();
    need(!unsettled.length, `The usage of ${unsettled.length === 1 ? 'batch' : 'batches'} ${unsettled.slice(0, 5).map(plain).join(', ')} was not settled. Settle it first: rw-batch.mjs settle METER.json --instance <instance-root> --run ${plain(unsettled[0])}; if it cannot be measured: rw-batch.mjs settle --not-metered "<reason>" --instance <instance-root> --run ${plain(unsettled[0])}`);
    // Each archive's batch record is read once here; one that cannot be read is kept, as null, for the commits made outside the kit.
    const archivedAll = archives.filter(id => !id.startsWith('.')).map(id => ({ id, record: readJSON(join(instance, ARCHIVE, id, 'batch.json')) })), archivedRecords = archivedAll.filter(({ record }) => record && typeof record === 'object');
    const pending = undelivered(instance, archivedAll);
    need(!pending, pending, 'PREVIOUS_BATCH_UNDELIVERED');
    const archived = archivedRecords.flatMap(({ record }) => Array.isArray(record.tickets) ? record.tickets : []).filter(entry => typeof entry?.id === 'string');
    let bundle;
    try { bundle = loadMethods(); } catch (error) { if (error instanceof MethodError) need(false, `The kit's method catalog cannot be verified (${error.message}); nothing was started. Restore the kit's pinned config/router-worker/catalog.json and agents/skill-packs/ files`); throw error; }
    const choices = methodChoices(bundle);
    checkBatch(batch, new Set(archived.map(entry => entry.id.toLowerCase())), choices);
    const plan = planChecksOf({ instance, tickets: batch.tickets, productRoot }); need(!plan.refusal, plan.refusal?.reason, plan.refusal?.code);
    const unindexed = unindexedLessons(instance, batch.tickets);
    need(!unindexed.length, `These lessons are not in the index ${LESSONS_FILE}: ${unindexed.join('; ')}. A ticket names only lessons the index holds: drop the id, or have the Coach add the lesson first. Nothing was started`);
    // Read again under the lock below; checked now as well, since it needs nothing from the product.
    confirmedOnly(batch, early); setupConfirmation(instance, batch);
    withinOutput(batch, early);
    // Owner rule of 2026-11-20: an escalated ticket blocks only itself and the tickets related to it; the rest of the plan goes on.
    const blocked = blockedTickets({ instance, tickets: batch.tickets, archived });
    need(!blocked.length, `These tickets are blocked by an escalation the owner has not acknowledged: ${blocked.slice(0, 10).map(entry => `${plain(entry.ticket)} (${plain(entry.escalation)})`).join(', ')}. A ticket is blocked when it is the escalated ticket, its paths overlap that ticket's paths, or it depends on a blocked ticket. Report the escalation to the owner and replan: a batch without these tickets opens. The owner lifts an escalation at an interactive terminal with: team-mode.mjs acknowledge <escalation id> --instance <instance-root>`, 'TICKET_ESCALATED');
    // Removals are judged against the archive, which a commit's record points to; a batch aborted before after is not archived.
    const lastFrozen = archivedRecords.map(({ record }) => record).filter(record => typeof record.openedAt === 'string').sort((a, b) => a.openedAt.localeCompare(b.openedAt)).at(-1)?.review;
    // ADR 0011, decision 10: the trigger list is frozen into the batch; a change since the last batch is logged once it opens.
    let review;
    try { review = loadReview({ instance }); } catch (error) { if (isReviewListError(error)) need(false, `${error.message}. Nothing was started`); throw error; }
    // Owner decision of 2026-11-20: every reviewer of the kit is staffed before a batch can need it.
    // A declared-sensitive ticket is flagged for Security by name (ADR 0011, decision 6).
    need(review.reviewers.includes('security'), 'The kit\'s review list names no security reviewer; a declared-sensitive ticket would go unreviewed. Nothing was started');
    const staffed = review.reviewers.map(reviewer => [reviewer, rosterWrapper(instance, reviewer)]), unstaffed = staffed.find(([, found]) => !found.name);
    need(!unstaffed, `The reviewer ${unstaffed?.[0]} is not staffed (${unstaffed?.[1].gap}); both reviewers (${review.reviewers.join(', ')}) are needed before a batch opens. Staff it in the Router/Worker team's governance, then switch again. Nothing was started`);
    const reviewWrappers = Object.fromEntries(staffed.map(([reviewer, found]) => [reviewer, found.name])), origin = originProblem({ instance, tickets: batch.tickets, archives: archivedAll });
    need(!origin, origin?.reason, origin?.code);
    const reviewedBefore = reviewHistory(instance, archivedAll.map(({ id }) => id));
    withinReview(batch, review, early.authorizationPerReviewerCall, reviewedBefore);
    let team;
    try { team = loadPackages({ instance, productRoot }); } catch (error) { if (isPackagesError(error)) need(false, `${error.message}. Nothing was started`); throw error; }
    try { batch = { ...batch, tickets: packagedTickets(batch, team) }; } catch (error) { if (isPackagesError(error)) need(false, error.message); throw error; }
    const packages = batch.tickets.map(ticket => packageOf(team, ticket));
    // ADR 0011, decision 7: a due periodic review is recorded before the next batch; one not obtained counts as recorded.
    const periodic = periodicDue({ instance, reviewers: review.reviewers });
    need(!periodic.due.length, periodicDueReason(periodic), 'PERIODIC_REVIEW_DUE');
    checkProduct(productRoot, startAsIs === true);
    const held = readLease({ productRoot });
    // A command's lock is judged by acquireLease, which takes it over once its process is gone.
    need(!(held.status === 'held' && held.lease.teamRoot === instance && held.lease.commandPid === undefined), 'This team holds the lock on the product repository but has no open batch: another "before" is running, or an earlier one died half-way. If nothing is running, clear it with: rw-batch.mjs abort --instance <instance-root>');

    const taken = acquireLease({ teamRoot: instance, productRoot });
    need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`);
    lease = taken.lease.digest;
    // With the lock held, no switch and no change of limits can run: what is read now is what the batch uses.
    const { profile, limits } = liveTeam(teamRoot, instanceRoot), product = checkProduct(productRoot, startAsIs === true), count = batch.tickets.length, rules = workerRules(instance), readings = readingsAtOpen(instance);
    // In a batch a worker's shell runs the commands the owner confirmed for the team, and no other, from the product root.
    need(quotable(productRoot), UNQUOTABLE);
    confirmedOnly(batch, limits);
    withinOutput(batch, limits);
    const estimated = withinReview(batch, review, limits.authorizationPerReviewerCall, reviewedBefore);
    const setup = setupConfirmation(instance, batch);
    // Decision 11: paths already changed are kept out of the tickets' commits, so none may lie where a ticket writes.
    const mixed = product.preexisting.filter(path => batch.tickets.some(ticket => ticket.paths.some(grant => covers(grant, path))));
    need(!mixed.length, `These paths are already changed and lie where a ticket of this batch writes (${mixed.slice(0, 5).map(plain).join(', ')}); they could not be kept out of its commit. Commit or discard them first`);
    const listings = productListings(productRoot);
    for (const ticket of batch.tickets) { checkSpelling(listings, ticket); checkFilesInProduct(productRoot, ticket); }
    const resumes = batch.tickets.map(ticket => ticket.resume === undefined ? null : resumePlan({ instance, productRoot, ticket }));
    for (const resume of resumes) need(!resume?.problem, resume?.problem);
    const plans = resumes.map(resume => resume?.plan ?? null), resumedPaths = plans.flatMap(plan => plan?.paths ?? []);
    const runsOf = earlierRuns(instance, archivedRecords), ran = batch.tickets.map((ticket, i) => runsOf(ticket, plans[i])), dropped = originDropped(batch.tickets, ran);
    need(!dropped, dropped?.reason, dropped?.code);
    checkRunsAgain(instance, batch.tickets, ran);
    const unseen = resumedPaths.length ? hiddenFromGit(productRoot, resumedPaths) : [];
    need(!unseen.length, `A resumed patch changes ${plain(unseen[0])}, which Git is told not to look at (assume-unchanged or skip-worktree): what the work tree holds there is not what Git reports. Clear it with: git update-index --no-assume-unchanged --no-skip-worktree -- <path>`);
    const gitCommands = batch.tickets.map(gitCommandsOf);
    const closed = readBoundary(instance);
    need(closed && closed.productRoot === productRoot, 'The write-boundary file is missing or was changed. Rebuild it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>');
    need(stateOf(closed) === 'closed', 'The write boundary is open: an earlier batch was not closed. Clear it with: rw-batch.mjs abort --instance <instance-root>');
    const hooks = hooksOf(productRoot), hooked = batch.tickets.flatMap(ticket => ticket.paths.filter(path => hooks.guarded.some(guard => overlap(path, guard) || overlap(path, `${guard}/**`))));
    need(!hooked.length, `The repository's commit hooks live in ${hooks.guarded.join(', ')}; no ticket writes there (${hooked.slice(0, 5).join(', ')}): a hook runs as the PM at the next commit`);
    const scanned = batch.tickets.flatMap(ticket => ticket.paths.filter(path => (limits.pushGatePaths ?? []).some(guarded => guards(guarded, path))).map(path => `${ticket.id} ${plain(path)}`));
    need(!scanned.length, `These tickets could write a file the push-gate check reads (${scanned.slice(0, 5).join(', ')}; pushGatePaths: ${limits.pushGatePaths?.map(plain).join(', ')}): the check runs from the commits it judges, so a ticket could change what judges it. Nothing was started. Leave those paths out of the tickets; the scanner's files change through an owner-reviewed commit outside the batch`);
    const wrappers = Object.fromEntries(Object.entries(closed.wrappers).map(([name, entry]) => [entry.duty, name]));
    const outside = outsideCommits(instance, archivedAll, productRoot, product.branch);

    // The default id is new at every "before": the same tickets prepared again are another run, and a run is told by its id.
    const counters = lifecycleCounters(instance), counter = counters[0] ?? null, first = batch.nextLifecycleNumber ?? counter;
    need(counters.length < 2, `${LIFECYCLE} has ${counters.length} "Next NNN to assign" lines: leave one, with the number of the next entry`);
    need(first !== null && (counter === null || first === counter), counter === null ? `${LIFECYCLE} has no "Next NNN to assign" line: give "nextLifecycleNumber" in the batch`
      : `The batch gives nextLifecycleNumber ${plain(first)} and ${LIFECYCLE} says the next entry is ${counter}: leave the field out and "before" takes the number the ledger holds`);
    const runId = batch.runId ?? `rw-${product.head.slice(0, 8)}-L${first}-${Date.now().toString(36)}`;
    need(typeof runId === 'string' && RUN_ID.test(runId) && !exists(join(instance, ARCHIVE, runId)), `The run id ${plain(runId)} is not a plain identifier, or a batch of that id was already closed; give another "runId"`);
    // Decision 10: the ceiling is computed, never chosen. The engine stops dispatching at 80% of it.
    const ceiling = count * limits.outputAllowancePerTicket + limits.guardianOutputShare, allPaths = [...new Set(batch.tickets.flatMap(ticket => ticket.paths))].sort();
    const run = { rounds: count, date: batch.date ?? new Date().toISOString().slice(0, 10), nextLifecycleNumber: first, runId,
      budgetCeilingTokens: ceiling, estimatedOutputTokens: Math.floor(ceiling / 2), guardianEstimateTokens: limits.authorizationPerTicket, maxAttemptsPerTicket: limits.attemptsPerTicket };
    const inputs = batch.tickets.map((ticket, i) => inputOf(ticket, { batch, profile, wrappers, product, productRoot, searchScript: searchScriptOf(resolve(teamRoot)), limits, allPaths, gitCommands: gitCommands[i], resumedPaths: plans[i]?.paths,
      ranBefore: ran[i].count ? { runs: ran[i].runs, count: ran[i].count, replan: ticket.replan } : null, pkg: packages[i], bundle, choices, rules }));
    // A ticket's text as the batch seals it: what a later batch compares to tell the same ticket (batch-check-only.mjs).
    const sealed = batch.tickets.map((ticket, i) => ({ id: ticket.id, title: ticket.title, goal: ticket.goal, acceptance: ticket.acceptance, commitMessage: ticket.commitMessage ?? `${ticket.id}: ${ticket.title}`, paths: ticket.paths, expectedPaths: inputs[i].proposal.expectedPaths, dependsOn: ticket.dependsOn ?? [], ...(ticket.sharedPaths ? { sharedPaths: ticket.sharedPaths } : {}), moves: ticket.moves ?? [], deletes: ticket.deletes ?? [], declared: declaredOf(ticket, batch.sensitivePaths), ...(ticket.origin ? { origin: ticket.origin } : {}), ...(ticket.readFirst ? { readFirst: ticket.readFirst } : {}),
      // The receipt of each method injected into the frozen brief, or "none": what the PM chose, counted at settle.
      methods: Object.fromEntries(Object.entries(ticket.methods).map(([duty, id]) => [duty, id === 'none' ? 'none' : selectMethods(bundle, methodCatalog(bundle), [id], duty, [id])[0].receipt])), ...(ticket.verificationCommands ? { verificationCommands: ticket.verificationCommands } : {}), ...(ticket.setupCommands ? { setupCommands: ticket.setupCommands } : {}), ...(ticket.lessons ? { lessons: ticket.lessons } : {}),
      ...(packages[i] ? { package: { name: packages[i].name, dir: packages[i].dir, interfaces: packages[i].interfaces, ...(packages[i].conventions ? { conventions: { path: packages[i].conventions.path, digest: packages[i].conventions.digest } } : {}) } } : {}) }));
    const checks = batch.tickets.map((ticket, i) => (ticket.checkOnly ? checkOnlySource({ instance, head: product.head, ticket, plan: plans[i], sealed: sealed[i], commands: batch.verificationCommands, runs: ran[i].every }) : null));
    for (const check of checks) need(!check?.problem, check?.problem);
    // An owner's exec worker could rewrite a shared file after its follower's work passed, and a follower's patch holds its owner's edit of it.
    for (const ticket of batch.tickets) for (const path of ticket.sharedPaths ?? []) {
      const owner = batch.tickets.find(other => other !== ticket && other.paths.some(entry => overlap(entry, path)));
      need(Boolean(ticket.checkOnly) === Boolean(owner.checkOnly), `Tickets ${owner.id} and ${ticket.id} share ${path}: they run check-only together or not at all. Give checkOnly to both, or leave it out of both`);
    }
    // The engine skips the dependents of a ticket whose check failed: it gets the dependencies inside this batch, by each ticket's own id.
    const dependsOn = batch.tickets.map(ticket => (ticket.dependsOn ?? []).map(id => batch.tickets.find(other => other.id.toLowerCase() === id.toLowerCase())?.id).filter(Boolean));
    // A board past the bound of the arguments keeps its own code: the PM answers it by moving tickets, not by changing one.
    const freeze = async given => {
      const frozen = await freezeRun({ inputs, run: given, teamRoot: instance, methodBundle: bundle, standingBatch: true, dependsOn, checkOnly: checks.map(Boolean) }), [refused] = frozen.errors ?? [];
      need(!refused, `The batch cannot be frozen: ${refused?.field}: ${refused?.reason}`, refused?.code === 'ARGS_TOO_LARGE' ? 'ARGS_TOO_LARGE' : undefined);
      return frozen;
    };
    let frozen = await freeze(run);
    if (manifest) {
      const chained = await manifest(frozen.args, { teamRoot: instance, productRoot, allowDirty: startAsIs === true });
      need(!chained.errors, chained.errors?.[0]?.reason);
      frozen = await freeze({ ...run, launchManifestDigest: chained.digest });
    }
    // The PM launches the engine by this script's path: the frozen arguments are never retyped.
    const engine = readFileSync(join(instance, ENGINE)), script = launchScript(engine, frozen.args);
    need(bytesDigest(engine) === frozen.record.engineDigest && script !== null, `${ENGINE} changed while the batch was being frozen, or does not read its arguments in exactly one place; run pin-kit.sh again, then before`);
    const isolation = observeIsolation({ teamRoot: instance, productRoot, lease, dispatch: 'engine', standing: [...STANDING, ...(startAsIs === true ? ['PRODUCT_DIRTY'] : [])] });
    need(!isolation.errors && isolation.status === 'clear', `The team or the product is not in a state to run a batch: ${isolation.errors?.[0]?.reason ?? isolation.findings.filter(f => f.severity !== 'accepted').map(f => `${f.code} (${f.detail})`).join('; ')}`);
    // Last of the checks, as the slowest; under the lock, so no other team's batch writes the tree they judge.
    const base = checkBase({ instance, productRoot, head: product.head, preexisting: product.preexisting, commands: batch.verificationCommands, allowed: limits.allowedCommands, declared: limits.verificationEnv ?? {}, run: runner });
    need(!base, base, 'BASE_TREE_NOT_VERIFIED');
    // Nothing may have appeared in the product since it was read: what is there now is what the record says was there.
    const now = checkProduct(productRoot, startAsIs === true);
    need(now.head === product.head && now.branch === product.branch && digest(now.preexisting) === digest(product.preexisting), 'The product repository changed while the batch was being prepared; run the command again');
    need(readLease({ productRoot }).lease?.digest === lease, 'The lock on the product repository was released while the batch was being prepared; run the command again');

    // The write boundary opens last, once nothing can refuse the batch any more but the record itself.
    const boundary = openBoundary({ teamRoot: instance, productRoot, writePaths: allPaths, commands: batch.verificationCommands, execCommands: [...gitCommands.flat(), ...batch.tickets.flatMap(ticket => ticket.setupCommands ?? [])] });
    opened = true;
    for (const plan of plans.filter(Boolean)) { applyResume(productRoot, plan); applied.push(plan); }
    // With every patch in the tree, a check-only ticket's paths hold what the earlier close sealed as passed, as Git would record it.
    batch.tickets.forEach((ticket, i) => { if (!checks[i]) return;
      let entries = null; try { entries = entriesOf(productRoot, product.head, checks[i].paths); } catch { /* a path Git cannot stage is not the content that passed */ }
      need(entries && digest(entries) === digest(checks[i].entries), `Ticket ${ticket.id} cannot run check-only: its patch does not give the content that passed its check in batch ${checks[i].source.runId}; it was changed since it was saved. Leave checkOnly out and the exec worker takes up the resumed work`); });
    const at = new Date().toISOString(), runsAgain = batch.tickets.flatMap((ticket, i) => ran[i].count ? [{ ticket: ticket.id, count: ran[i].count, replan: ticket.replan }] : []);
    const body = { schemaVersion: 1, stage: 'batch-open', runId: frozen.args.runId, openedAt: at, productRoot, productHead: product.head, branch: product.branch,
      startedAsIs: startAsIs === true, preexisting: product.preexisting, preexistingContent: contentOf(productRoot, product.preexisting), hooks, lease, boundaryDigest: boundary.digest, hookLogsCommands: true, hookLogsExits: true, runFaultJudged: true, isolationDigest: isolation.digest,
      limits, ceiling: { outputTokens: ceiling, stopLine: Math.floor(ceiling * 4 / 5) },
      tickets: batch.tickets.map((ticket, i) => ({ ...sealed[i], earlierRuns: { runs: ran[i].runs, count: ran[i].count }, ...(ticket.continues ? { continues: ticket.continues } : {}), ...(ticket.replan ? { replan: ticket.replan } : {}),
        ...(plans[i] ? { resume: { patch: plans[i].patch, digest: plans[i].digest, paths: plans[i].paths, content: contentOf(productRoot, plans[i].paths) } } : {}), ...(checks[i] ? { checkOnly: checks[i].source } : {}) })),
      ...(runsAgain.length ? { runsAgain } : {}), ...(team ? { packages: { file: PACKAGES, digest: team.digest, packages: team.packages.map(({ name, dir, interfaces }) => ({ name, dir, interfaces })) } } : {}), sensitivePaths: batch.sensitivePaths, verificationCommands: batch.verificationCommands, review, reviewWrappers, reviewEstimate: estimated, triggerChanges: triggerChanges(lastFrozen, review), outsideCommits: outside, ...(setup ? { setup } : {}),
      // The files the sections of the arguments were rendered from; smoke-verify walks each section by these sizes and digests.
      workerRules: Object.fromEntries(Object.entries(rules).map(([name, { path, digest: sealed, text }]) => [name, { path, digest: sealed, bytes: Buffer.byteLength(text) }])),
      readings, planChecks: plan.checks, launchManifest: manifest ? 'chained' : 'absent', kit: { commit: pinnedKit(instance) }, runRecord: frozen.record, args: frozen.args, launch: { script: LAUNCH_FILE, digest: bytesDigest(script) } };
    const record = { ...body, digest: digest(body) };
    // The ledger lines come before the record: a before that dies between leaves lines of a batch that never opened, which
    // the next before writes again, and never an open batch the ledger does not name.
    // Decision 11: starting on a repository that is not clean is the PM's explicit choice, and it is logged.
    if (record.startedAsIs && product.preexisting.length)
      appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${record.runId} STARTED AS IS: ${product.preexisting.length} path(s) were already changed and are kept out of the tickets' commits (${product.preexisting.slice(0, 10).map(plain).join(', ')}${product.preexisting.length > 10 ? ', ...' : ''}).\n`);
    // The resumed work enters the batch as the ticket's: the ledger names the patch it came from.
    const resumed = record.tickets.filter(entry => entry.resume).map(entry => `${at.slice(0, 10)} BATCH ${record.runId} RESUMES ${entry.id} from ${plain(entry.resume.patch)} (${entry.resume.digest.slice(0, 19)}…, ${entry.resume.paths.length} path(s)), applied to the work tree by before.\n`).join('')
      + record.tickets.filter(entry => entry.checkOnly).map(entry => `${at.slice(0, 10)} BATCH ${record.runId} CHECKS ${entry.id} ONLY: its work passed its check in batch ${entry.checkOnly.runId} on this HEAD, with this text; no exec call.\n`).join('');
    const hand = outside.commits ?? [], made = hand.length ? `${at.slice(0, 10)} BATCH ${record.runId} COMMITS MADE OUTSIDE THE KIT (owner spot review): ${outside.count} commit(s) on ${plain(product.branch)} ${outside.reason ? `since batch ${plain(outside.since.runId)}: ${outside.reason}` : `since batch ${plain(outside.since.runId)} ended at ${outside.since.commit.slice(0, 8)}`} (${hand.slice(0, 10).map(sha => sha.slice(0, 8)).join(', ')}${outside.count > 10 ? ', ...' : ''}).\n`
      : outside.commits === null && outside.since ? `${at.slice(0, 10)} BATCH ${record.runId} COMMITS MADE OUTSIDE THE KIT CANNOT BE TOLD (owner spot review): on ${plain(product.branch)} since batch ${plain(outside.since.runId)}: ${outside.reason}.\n` : '';
    // ADR 0010, amendment of 2026-11-27: a ticket whose work ran before and was not committed is named for the owner, with its replan.
    const again = record.tickets.filter(entry => entry.earlierRuns.count).map(({ id, continues, earlierRuns: { runs, count }, replan }) => `${at.slice(0, 10)} BATCH ${record.runId} RUNS ${id} AGAIN${continues ? ` (continues ${continues})` : ''} (owner spot review): ${count} earlier run(s) by the engine that the kit did not commit: ${count > 10 ? '..., ' : ''}${runs.slice(-10).map(run => `${plain(run.runId)} as ${plain(run.ticket)} (${run.status})`).join(', ')}. Replanned by the PM: cause: ${replan.cause}; feasible: ${replan.feasible}; change: ${replan.change}.\n`).join('');
    // The setup line uses the owner's confirmation up: no later batch runs those commands on it.
    const setupRun = setup ? usedLine(at, record.runId, batch.tickets.filter(ticket => ticket.setupCommands), setup.proposal) : '';
    if (made || again || resumed || setupRun) appendFileSync(join(instance, LEDGER), made + again + resumed + setupRun);
    recordFrozen({ instance, review, changes: record.triggerChanges, runId: record.runId, at });
    // No batch is open: a record of an earlier one still in the root must not be read or archived as this one's.
    for (const file of [PROGRESS_FILE, RETURN_FILE, SETTLE_FILE, VERDICTS_FILE, ...review.reviewers.map(REVIEW_FILE)]) rmSync(join(instance, file), { force: true });
    writeFileSync(join(instance, LAUNCH_FILE), script);
    writeFileSync(join(instance, BATCH_FILE), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    lease = null; opened = false; applied.length = 0;
    return record;
  } catch (error) {
    const stuck = applied.reverse().filter(plan => !revertResume(productRoot, plan)).map(plan => plain(plan.patch));
    const note = stuck.length ? ` The patch ${stuck.join(', ')} was applied and could not be taken back out of the product work tree; discard what it changed before the next batch.` : '';
    if (error instanceof Refusal) return refuse(error.message + note, error.code);
    return refuse((['BOUNDARY_REFUSED', 'RESUME_NOT_APPLIED'].includes(error?.code) ? error.message : `The batch could not be prepared: ${error?.code ?? error?.message}`) + note);
  } finally {
    if (opened) try { closeBoundary({ teamRoot: instance }); } catch { /* the next before names it and points to abort */ }
    if (lease) releaseLease({ productRoot, lease });
  }
}

// Clears a batch that will not be run, or what a "before" that died left behind: the boundary is closed, this
// team's lock is released and the batch record removed. It checks nothing about the work; that is "after".
export function abortBatch({ teamRoot, instanceRoot }) {
  try {
    let instance;
    try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
    const profile = readJSON(join(instance, MODE_FILE)), productRoot = profile?.spec?.project?.productRoot;
    need(profile?.mode === 'router-worker' && profile.status === 'live' && typeof productRoot === 'string', 'The team is not live in Router/Worker mode');
    need(!exists(join(instance, JOURNAL)), 'A mode switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
    const record = readJSON(join(instance, BATCH_FILE)), held = readLease({ productRoot }), boundary = readBoundary(instance);
    const ours = held.status === 'held' && held.lease.teamRoot === instance, open = boundary ? stateOf(boundary) !== 'closed' : false;
    // Neither a command of this team nor an after of this batch that still runs loses its lock or its records under it.
    need(!(ours && commandRunning(held.lease)), `A command of this team holds the lock on the product repository and is still running (process ${held.lease?.commandPid}): wait for it to end, or stop it, then run abort again. If process ${held.lease?.commandPid} is not a command of the kit (its id was given to another program), release the lock with: node kit/scripts/lease-router-worker.mjs release --product-root <product-root> --lease ${held.lease?.digest}`);
    const closed = readJSON(join(instance, AFTER_FILE));
    need(!(closed?.stage === 'batch-closing' && alive(closed.pid)), `An after of this batch is still running (process ${plain(closed?.pid)}); it may be running the verification commands: wait for it to end, or stop it, then run abort again. If process ${plain(closed?.pid)} is not an after of this batch (its id was given to another program), remove ${AFTER_FILE}, which then holds only that claim, and run abort again`);
    const hooksMoved = typeof record?.hooks?.digest === 'string' && hooksOf(productRoot).digest !== record.hooks.digest ? `${HOOKS_MOVED}. ` : '';
    // After releases the lock when it closes a batch: a free lock is reported as such, not as a release that failed.
    const lockReleased = ours || (held.status === 'free' ? 'already-free' : false);
    // A batch that after claimed or closed and commit cannot finish: the boundary is closed and the lock released
    // if after did not get that far, its records are archived, and nothing is committed.
    if (exists(join(instance, AFTER_FILE))) {
      if (open) closeBoundary({ teamRoot: instance });
      if (ours) { const released = releaseLease({ productRoot, lease: held.lease.digest }); need(!released.errors, `The lock could not be released: ${released.errors?.[0]?.reason}`); }
      const id = typeof record?.runId === 'string' && RUN_ID.test(record.runId) && !exists(join(instance, ARCHIVE, record.runId)) ? record.runId : `unreadable-${Date.now()}`;
      // Commits the kit already made for this batch are named: they are on the branch and stay there.
      const made = (readJSON(join(instance, PROGRESS_FILE))?.commits ?? []).filter(commit => typeof commit?.ticket === 'string' && TICKET_ID.test(commit.ticket) && /^[a-f0-9]{40}$/.test(commit?.sha ?? '')).map(commit => `${commit.ticket} ${commit.sha.slice(0, 8)}`);
      // ADR 0011, amendment of 2026-11-26: no ticket flagged for review that no review passed is left for a commit by hand.
      // left refuses a batch whose records were changed, so its work is saved by hand.
      const traced = attributable(record, closed), unknown = `the batch's records are not the ones before and after wrote, so ${BY_HAND}`;
      // Patches after, resolve or an earlier abort already saved, which records that cannot be traced do not name.
      const found = traced ? [] : [...new Set([record?.runId, closed?.runId])].filter(name => typeof name === 'string' && RUN_ID.test(name)).flatMap(name => [`${LEFT}/${name}`, `${HELD}/${name}`])
        .flatMap(folder => { try { return readdirSync(join(instance, folder)).filter(file => file.endsWith('.patch') && TICKET_ID.test(file.slice(0, -6))).sort().map(file => `${folder}/${file}`); } catch { return []; } });
      const holds = holdUnpassed({ instance, productRoot, runId: id }), [out, stuck, gone] = ['patch', 'in-tree', 'not-in-tree'].map(state => holds.filter(entry => entry.state === state));
      // after saved these and took them out of the tree; they stay patches.
      const aside = traced && Array.isArray(closed.setAside) ? closed.setAside.filter(entry => entry?.state === 'patch' && TICKET_ID.test(entry.ticket ?? '') && entry.patch === leftAt(closed.runId, entry.ticket) && exists(join(instance, entry.patch))) : [];
      const work = (made.length ? `${made.length} commit(s) were already made by the kit and stay on the branch (${made.join(', ')}); the rest of what the batch changed is still in the product work tree` : 'Nothing was committed by the kit; what the batch changed is still in the product work tree') + (out.length ? ', less the tickets held as patches' : '');
      const named = [aside.length ? `Set aside by after as patches, out of the work tree: ${aside.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : '',
        out.length ? `Held as patches, out of the work tree: ${out.map(entry => `${entry.ticket} (${entry.reason}${entry.by === 'resolve' ? ', by resolve' : ''}) ${entry.patch}`).join(', ')}` : '',
        stuck.length ? `LEFT IN THE WORK TREE with no review passed, since abort could not take them out: ${stuck.map(entry => `${entry.ticket} (${entry.reason}; ${entry.problem}${entry.patch ? `; ${savedWhole(entry.patch)}` : ''})`).join(', ')}` : '',
        gone.length ? `Flagged for review, not passed, and no longer in the work tree: ${gone.map(entry => `${entry.ticket} (${entry.reason})`).join(', ')}` : '',
        found.length ? `Already saved as patches for this batch, and taken out of the work tree or being taken out: ${found.join(', ')}; that work is not saved again by hand` : ''].filter(Boolean).map(text => ` ${text}.`).join('');
      const stamp = new Date().toISOString(), note = { schemaVersion: 1, stage: 'batch-archived-without-commit', runId: id, archivedAt: stamp, commitsMade: made, held: holds, boundary: boundary ? 'closed' : 'not-restored', lockReleased,
        next: `${hooksMoved}${work}: ${traced ? `save the work each ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}, then commit by hand on the working branch, or discard, only what belongs to no ticket${stuck.length ? '; a ticket left in the work tree that no review passed is never committed by hand: once the cause named below is gone, left saves it, unless abort already saved its patch' : ''}` : unknown}.${named}${out.length || stuck.length || aside.length ? ' A held patch comes back as the resume of a ticket of a later batch, where it is checked and reviewed as that ticket\'s work.' : ''}${boundary ? '' : ' The write-boundary file is missing or was changed: the owner rebuilds it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>'}` };
      appendFileSync(join(instance, LEDGER), `${stamp.slice(0, 10)} BATCH ${id} ARCHIVED WITHOUT COMMIT by rw-batch.mjs abort: the batch was not finished by the kit. ${work}${traced ? '' : `: ${unknown}`}.${named}\n`);
      archiveBatch(instance, id, { 'abandoned.json': { ...note, digest: digest(note) } }, RECORDS);
      return { ...note, digest: digest(note) };
    }
    need(exists(join(instance, BATCH_FILE)) || ours || open, 'There is no batch to abort');
    if (open) closeBoundary({ teamRoot: instance });
    if (ours) { const released = releaseLease({ productRoot, lease: held.lease.digest }); need(!released.errors, `The lock could not be released: ${released.errors?.[0]?.reason}`); }
    // The record is a file the PM can write; only a well-formed id reaches the ledger.
    const named = record?.runId ?? boundary?.runId, at = new Date().toISOString(), runId = typeof named === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(named) ? named : null;
    // A boundary that is missing or was changed refuses every subagent's write and shell command. This command cannot rebuild it; team-mode.mjs boundary does.
    appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${runId ?? '(no readable record)'} ABORTED by rw-batch.mjs abort: ${boundary ? 'the write boundary is closed' : 'the write boundary is missing or was changed and was NOT restored'}${ours ? ', the lock released' : ''}. Nothing about the work was checked.\n`);
    rmSync(join(instance, LAUNCH_FILE), { force: true });
    rmSync(join(instance, BATCH_FILE), { recursive: true, force: true });
    const body = { schemaVersion: 1, stage: 'batch-aborted', runId, boundary: boundary ? 'closed' : 'not-restored', lockReleased, abortedAt: at,
      ...(boundary && !hooksMoved ? {} : { next: `${hooksMoved}${boundary ? '' : 'The write boundary is missing or was changed: every subagent write and shell command is refused until the owner rebuilds it with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>'}`.trim() }) };
    return { ...body, digest: digest(body) };
  } catch (error) {
    return refuse(error instanceof Refusal || error?.code === 'BOUNDARY_REFUSED' ? error.message : `The batch could not be aborted: ${error?.code ?? error?.message}`);
  }
}
