import { TICKET_ID } from './ticket-id.mjs';
import { within, quotable } from './write-boundary.mjs';
import { resumePathProblem } from './batch-resume.mjs';
import { checkOnlyFieldProblem } from './batch-check-only.mjs';
import { PACKAGE_NAME } from './packages.mjs';
import { setupProblem } from './setup.mjs';
import { lessonsWellFormed, LESSONS_FILE, MAX_LESSONS } from './lessons.mjs';
import { readFirstProblem } from './read-first.mjs';
import { MAX_TITLE, MAX_TEXT, MAX_LIST, isText, isPath, isIdentifier } from './compile.mjs';
import { oneLine, plain, given, givenOf, UNSAFE } from './batch-files.mjs';
import { covers, overlap } from './path-grants.mjs';
import { need, gather, needNone } from './refusals.mjs';
import { SIZES } from './output-sizes.mjs';

// The form of a batch draft, as the PM wrote it: every problem of each ticket's own, then the checks across tickets.
const TICKET_FIELDS = ['id', 'title', 'goal', 'acceptance', 'paths', 'estimate'], TICKET_OPTIONAL = ['expectedPaths', 'commitMessage', 'dependsOn', 'sharedPaths', 'riskFlags', 'moves', 'deletes', 'resume', 'checkOnly', 'continues', 'replan', 'verificationCommands', 'package', 'setupCommands', 'lessons', 'origin', 'readFirst'], BATCH_FIELDS = ['tickets', 'verificationCommands', 'sensitivePaths'];
// The compiler's estimate is input-side; outputTokens is the PM's estimate in the unit the engine's gate meters.
export const INPUT_ESTIMATE = ['execTokens', 'checkTokens', 'reworkTokens'], ESTIMATE = [...INPUT_ESTIMATE, 'outputTokens'], MAX_PATHS = 100, MAX_FLAGS = 10;
// ADR 0010, amendment of 2026-11-27: what the PM writes for a ticket that runs again.
export const REPLAN = ['cause', 'feasible', 'change'];
// Never a ticket's to write: Git's own files run code at the PM's next commit, and .claude holds agents and hooks.
const RESERVED = ['.git', '.claude'];
const reserved = path => { const parts = path.toLowerCase().split('/'); return RESERVED.includes(parts[0]) || parts.includes('.git'); };
const strings = (value, min = 1) => Array.isArray(value) && value.length >= min && value.every(entry => typeof entry === 'string' && entry);

const carriesMethods = ticket => Boolean(ticket) && typeof ticket === 'object' && Object.hasOwn(ticket, 'methods');
// A draft written for an earlier kit still carries `methods`: it is taken out before anything reads the tickets.
export const withoutMethods = batch => !Array.isArray(batch?.tickets) || !batch.tickets.some(carriesMethods) ? batch
  : { ...batch, tickets: batch.tickets.map(ticket => { if (!carriesMethods(ticket)) return ticket; const { methods, ...rest } = ticket; return rest; }) };
export const methodsNotice = batch => withoutMethods(batch) === batch ? {} : { notice: 'The tickets carry "methods", a field that is no longer used and was ignored: leave it out of the batch file' };

// `known` holds the ids of the tickets of archived batches.
export function checkBatch(batch, known) {
  need(batch && typeof batch === 'object' && !Array.isArray(batch) && BATCH_FIELDS.every(key => Object.hasOwn(batch, key))
    && Object.keys(batch).every(key => [...BATCH_FIELDS, 'nextLifecycleNumber', 'runId', 'date'].includes(key)), `The batch must carry ${BATCH_FIELDS.join(', ')} and optionally nextLifecycleNumber, runId, date`);
  need(Array.isArray(batch.tickets) && batch.tickets.length >= 1 && batch.tickets.length <= MAX_PATHS, `The batch must list 1 to ${MAX_PATHS} tickets`);
  const listed = strings(batch.verificationCommands) && batch.verificationCommands.length <= MAX_PATHS;
  const problems = gather(() => need(strings(batch.sensitivePaths) && batch.sensitivePaths.length <= MAX_PATHS, `sensitivePaths must list 1 to ${MAX_PATHS} paths; a ticket that can write one is always reviewed by Security`),
    () => need(listed, `verificationCommands must list 1 to ${MAX_PATHS} commands`));
  const named = new Set(batch.tickets.filter(validId).map(ticket => ticket.id.toLowerCase()));
  const ids = new Set(), checked = batch.tickets.map((ticket, i) => ticketProblems(batch, ticket, i, { ids, named, known, listed }));
  // The compiler's text limits come last, so a draft's first refusal is the one the form check gave without them.
  needNone([...problems, ...checked.flatMap(found => found.form), ...checked.flatMap(found => found.limits)]);
  checkAcross(batch);
}

const validId = ticket => Boolean(ticket) && typeof ticket === 'object' && typeof ticket.id === 'string' && TICKET_ID.test(ticket.id);
const movesShaped = ticket => ticket.moves === undefined || (Array.isArray(ticket.moves) && ticket.moves.length <= MAX_PATHS && ticket.moves.every(isMove));
const deletesShaped = ticket => ticket.deletes === undefined || (Array.isArray(ticket.deletes) && ticket.deletes.length <= MAX_PATHS);

// A ticket that is not an object, is incomplete or cannot be told by its id reports that alone; each other check runs
// unless it reads what a failed one checks. {form, limits}: limits are the compiler's text limits.
function ticketProblems(batch, ticket, i, { ids, named, known, listed }) {
  const unnamed = gather(() => {
    need(ticket && typeof ticket === 'object' && !Array.isArray(ticket), `Ticket ${i + 1} is not an object`);
    const missing = TICKET_FIELDS.filter(key => ticket[key] === undefined || ticket[key] === null || ticket[key] === '' || (Array.isArray(ticket[key]) && !ticket[key].length));
    need(!missing.length, `Ticket ${validId(ticket) ? ticket.id : i + 1} is incomplete: ${missing.join(', ')} missing`);
    need(validId(ticket), `Ticket ${i + 1}: the id must be 1 to 40 letters, digits, dots, dashes, underscores or '#', as the tracker writes it ("TRK#12"), not starting with a dot or dash${given(ticket.id, 40)}`);
    need(!ids.has(ticket.id.toLowerCase()), `Ticket ${ticket.id} appears twice`);
  });
  if (unnamed.length) return { form: unnamed, limits: [] };
  ids.add(ticket.id.toLowerCase());
  const paths = strings(ticket.paths), estimated = ticket.estimate && typeof ticket.estimate === 'object' && Object.keys(ticket.estimate).sort().join() === [...ESTIMATE].sort().join();
  const literalPaths = paths && ticket.paths.every(path => isPath(path.endsWith('/**') ? path.slice(0, -3) : path)) && new Set(ticket.paths).size === ticket.paths.length;
  const files = paths ? ticket.paths.filter(path => !path.endsWith('/**')) : [];
  const expected = paths && (ticket.expectedPaths === undefined ? files.length > 0 : strings(ticket.expectedPaths));
  const flagged = ticket.riskFlags !== undefined && strings(ticket.riskFlags) && ticket.riskFlags.length <= MAX_FLAGS && ticket.riskFlags.every(flag => TICKET_ID.test(flag))
    && new Set(ticket.riskFlags.map(flag => flag.toLowerCase())).size === ticket.riskFlags.length;
  const flags = `Ticket ${ticket.id}: riskFlags must list 1 to ${MAX_FLAGS} plain names ("auth", "payments"), each named once`;
  const chained = Array.isArray(ticket.dependsOn) && ticket.dependsOn.length <= MAX_PATHS && ticket.dependsOn.every(id => typeof id === 'string' && TICKET_ID.test(id)) && new Set(ticket.dependsOn.map(id => id.toLowerCase())).size === ticket.dependsOn.length;
  const form = gather(
    () => need(Object.keys(ticket).every(key => [...TICKET_FIELDS, 'size', ...TICKET_OPTIONAL].includes(key)), `Ticket ${ticket.id} carries a field the batch does not know`),
    () => need(oneLine(ticket.title), `Ticket ${ticket.id}: title must be one line of at most ${MAX_TITLE} characters, with no space at either end${given(ticket.title, MAX_TITLE)}`),
    ...(ticket.commitMessage === undefined ? [] : [() => need(oneLine(ticket.commitMessage), `Ticket ${ticket.id}: commitMessage must be one line of at most 200 characters, with no space at either end${given(ticket.commitMessage)}`)]),
    () => need(paths, `Ticket ${ticket.id}: paths must be a list of files or folder grants ("src/x.ts", "src/list/**")`),
    () => need(estimated, `Ticket ${ticket.id}: the estimate must carry exactly ${ESTIMATE.join(', ')}`),
    ...(estimated ? [() => need(Number.isSafeInteger(ticket.estimate.outputTokens) && ticket.estimate.outputTokens > 0, `Ticket ${ticket.id}: estimate.outputTokens must be a whole number above 0: the output tokens of its exec and check together, thinking included`)] : []),
    () => need(SIZES.includes(ticket.size), `Ticket ${ticket.id}: size must be "S", "M" or "L": the team's output allowance for that size bounds the estimate`),
    ...(paths ? [() => { const claimed = ticket.paths.filter(reserved); need(!claimed.length, `Ticket ${ticket.id} claims ${claimed.join(', ')}; no ticket writes under ${RESERVED.join(' or ')}`); },
      () => checkFiles(ticket)] : []),
    ...(listed ? [() => need(ticket.verificationCommands === undefined || (strings(ticket.verificationCommands) && ticket.verificationCommands.every(command => batch.verificationCommands.includes(command))
      && new Set(ticket.verificationCommands).size === ticket.verificationCommands.length),
      `Ticket ${ticket.id}: verificationCommands must list 1 or more of the batch's verification commands, each once; its workers run only those. A command the batch does not list is added to the batch's verificationCommands first`)] : []),
    () => need(ticket.package === undefined || (typeof ticket.package === 'string' && PACKAGE_NAME.test(ticket.package)), `Ticket ${ticket.id}: package must name a package of profiles/packages.json`),
    () => { const problem = resumePathProblem(ticket); need(!problem, problem); },
    // checkOnly reads the moves, deletes and setup commands.
    ...(movesShaped(ticket) && deletesShaped(ticket) && (ticket.setupCommands === undefined || !setupProblem(ticket.setupCommands)) ? [() => { const problem = checkOnlyFieldProblem(ticket); need(!problem, problem); }] : []),
    () => { const problem = readFirstProblem(ticket); need(!problem, problem); },
    () => need(ticket.continues === undefined || (typeof ticket.continues === 'string' && TICKET_ID.test(ticket.continues) && ticket.continues.toLowerCase() !== ticket.id.toLowerCase()),
      `Ticket ${ticket.id}: continues must name the id of the earlier ticket whose work this one takes up, not its own`),
    () => need(ticket.replan === undefined || (ticket.replan && typeof ticket.replan === 'object' && !Array.isArray(ticket.replan) && Object.keys(ticket.replan).sort().join() === [...REPLAN].sort().join() && REPLAN.every(key => oneLine(ticket.replan[key]))),
      `Ticket ${ticket.id}: replan must carry exactly cause, feasible and change, each one line of at most 200 characters, with no space at either end${givenOf(REPLAN.map(key => [key, ticket.replan?.[key]]))}`),
    () => need(ticket.riskFlags === undefined || flagged, flags),
    () => need(ticket.setupCommands === undefined || !setupProblem(ticket.setupCommands), `Ticket ${ticket.id}: ${setupProblem(ticket.setupCommands)}`),
    () => need(ticket.lessons === undefined || lessonsWellFormed(ticket.lessons), `Ticket ${ticket.id}: lessons must list 1 to ${MAX_LESSONS} lesson ids as ${LESSONS_FILE} writes them ("L07"), each named once`),
    ...(paths ? [() => need(expected, `Ticket ${ticket.id} grants only folders; add "expectedPaths" with at least one file the worker is expected to touch`),
      () => need(ticket.sharedPaths === undefined || (strings(ticket.sharedPaths) && ticket.sharedPaths.every(path => !path.includes('*') && files.includes(path)) && new Set(ticket.sharedPaths).size === ticket.sharedPaths.length),
        `Ticket ${ticket.id}: sharedPaths must list exact files of its own paths, each once, no folder grant: each a file that an earlier ticket of the batch, which this one depends on, also claims`)] : []),
    ...(ticket.dependsOn === undefined ? [] : [() => need(chained, `Ticket ${ticket.id}: dependsOn must be a list of ticket ids, each named once`)]),
    ...(ticket.dependsOn !== undefined && chained ? [() => {
      // The tickets of a batch run in order: a ticket can wait only on one that runs before it.
      const later = ticket.dependsOn.find(id => batch.tickets.slice(i).some(other => String(other?.id).toLowerCase() === id.toLowerCase()));
      need(!later, `Ticket ${ticket.id} depends on ${later}, which does not run before it in this batch`);
      const unknown = ticket.dependsOn.find(id => !named.has(id.toLowerCase()) && !known.has(id.toLowerCase()));
      need(!unknown, `Ticket ${ticket.id} depends on ${unknown}, which is not a ticket of this batch or of an archived batch`);
    }] : []));
  const limits = gather(
    ...(oneLine(ticket.title) ? [() => need(ticket.title.length <= MAX_TITLE, `Ticket ${ticket.id}: title must be at most ${MAX_TITLE} characters (${ticket.title.length} given)`)] : []),
    () => need(isText(ticket.goal), `Ticket ${ticket.id}: goal must be text on one line of at most ${MAX_TEXT} characters, with no control character${typeof ticket.goal === 'string' ? ` (${ticket.goal.length} given)` : ''}`),
    () => need(Array.isArray(ticket.acceptance) && ticket.acceptance.length <= MAX_LIST && ticket.acceptance.every(item => isText(item)) && new Set(ticket.acceptance).size === ticket.acceptance.length,
      `Ticket ${ticket.id}: acceptance must list 1 to ${MAX_LIST} items, each once, each text on one line of at most ${MAX_TEXT} characters, with no control character${Array.isArray(ticket.acceptance) ? givenOf(ticket.acceptance.map((item, n) => [`item ${n + 1}`, item]), MAX_TEXT) : ''}`),
    ...(paths ? [() => need(literalPaths, `Ticket ${ticket.id}: paths must name each file or folder grant once, as a literal path of the product of at most 512 characters: no pattern but a final "/**", no "." or "..", no leading "/", no control character${givenOf(ticket.paths.map((path, n) => [`path ${n + 1}`, path.replace(/\/\*\*$/, '')]), 512)}`)] : []),
    ...(estimated ? [() => need(INPUT_ESTIMATE.every(key => Number.isSafeInteger(ticket.estimate[key]) && ticket.estimate[key] > 0), `Ticket ${ticket.id}: estimate.${INPUT_ESTIMATE.join(', ')} must each be a whole number above 0`)] : []),
    ...(flagged ? [() => need(ticket.riskFlags.every(isIdentifier), flags)] : []),
    ...(literalPaths && expected ? [() => need(ticket.expectedPaths === undefined || (ticket.expectedPaths.length <= MAX_LIST && ticket.expectedPaths.every(path => isPath(path) && within(path, ticket.paths)) && new Set(ticket.expectedPaths).size === ticket.expectedPaths.length),
      `Ticket ${ticket.id}: expectedPaths must list at most ${MAX_LIST} files, each once, each a literal path inside the ticket's paths, written in the same case`)] : []));
  return { form, limits };
}

function checkAcross(batch) {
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

// ADR 0010, amendment of 2026-11-24: the files a ticket moves or deletes with Git. Each is one literal path inside
// its grant, written into a quoted shell command, and named once.
const literal = path => typeof path === 'string' && path.length <= 512 && quotable(path) && !path.match(UNSAFE) && !/[*?[\]{}:]/.test(path) && path === path.normalize('NFC') && path.split('/').every(part => part && part !== '.' && part !== '..' && part === part.trim());
// One file on a case-insensitive file system that does not tell composed from decomposed Unicode, as APFS.
export const fold = path => path.normalize('NFC').toLowerCase();
const isMove = move => move && typeof move === 'object' && !Array.isArray(move) && Object.keys(move).sort().join() === 'from,to';
export const named = ticket => [...(ticket.moves ?? []).flatMap(move => [move.from, move.to]), ...(ticket.deletes ?? [])];
function checkFiles(ticket) {
  // An empty list declares nothing, as an absent one.
  need(movesShaped(ticket),
    `Ticket ${ticket.id}: moves must list at most ${MAX_PATHS} moves, each { "from": "<file>", "to": "<file>" }`);
  need(deletesShaped(ticket), `Ticket ${ticket.id}: deletes must list at most ${MAX_PATHS} files`);
  const files = named(ticket), odd = files.filter(path => !literal(path));
  need(!odd.length, `Ticket ${ticket.id}: ${JSON.stringify(plain(String(odd[0])))} is not one plain file path a quoted shell command can hold (no folder grant, no "." or "..", none of " $ \` \\ ! * ? [ ] { } :, no control, bidirectional or zero-width character, written in composed Unicode (NFC), at most 512 characters)${given(odd[0], 512)}`);
  const kept = files.filter(reserved);
  need(!kept.length, `Ticket ${ticket.id} moves or deletes ${kept[0]}; no ticket writes under ${RESERVED.join(' or ')}`);
  const outside = files.filter(path => !within(path, ticket.paths)), grant = ticket.paths.find(entry => outside.length && covers(entry, outside[0]));
  need(!outside.length, grant ? `Ticket ${ticket.id} moves or deletes ${outside[0]}, which its paths grant only in another case (${grant}): write it as ${grant.endsWith('/**') ? grant.slice(0, -2) + outside[0].slice(grant.length - 2) : grant}`
    : `Ticket ${ticket.id} moves or deletes ${outside[0]}, outside its paths; add it to the ticket's paths`);
  const twice = files.find((path, i) => files.findIndex(other => fold(other) === fold(path)) !== i);
  need(twice === undefined, `Ticket ${ticket.id} names ${twice} twice in its moves and deletes`);
}
