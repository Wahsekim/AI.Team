import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { globOf, relativePath } from './review-triggers.mjs';
import { TICKET_ID } from './ticket-id.mjs';
import { ARCHIVE, RUN_ID, plain, readJSON } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { literal } from './read-first.mjs';
import { goneIn } from './undeclared-delete.mjs';
import { slowCommands, commandsMeasured } from './slow-command.mjs';
import { withPackageCommands } from './packages.mjs';

// The plan checks of a batch draft (batch-reference.md, "Plan checks"): rules a team proved by hand, run by before and by
// rw-batch.mjs plan-check. Each rule's mode comes from the team's profiles/plan-checks.json.
export const PLAN_CHECKS = 'profiles/plan-checks.json', REFUSED = 'PLAN_CHECK_REFUSED';
const MODES = ['off', 'hint', 'refuse'];

// Text that is not text is another check's to refuse, by its field.
const proseOf = ticket => [ticket.goal, ...(Array.isArray(ticket.acceptance) ? ticket.acceptance : [])].filter(text => typeof text === 'string');
const lower = text => text.toLowerCase();
const wholeWord = word => new RegExp(`(^|[^\\p{L}\\p{N}_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}_])`, 'iu');
const suiteWide = (ticket, { paths = [], words = [] }) => ticket.paths.some(path => paths.some(pattern => globOf(pattern).test(path)))
  || words.some(word => proseOf(ticket).some(text => wholeWord(word).test(text)));

// The ids after position i that depend on its ticket, directly or through tickets between them: one pass in order, so only backward links count.
const dependentsOf = (tickets, i) => tickets.slice(i + 1).reduce((held, later) => ((later.dependsOn ?? []).some(id => held.has(lower(id))) ? new Set([...held, lower(later.id)]) : held), new Set([lower(tickets[i].id)]));

function suiteOrder(tickets, config) {
  const wide = ticket => suiteWide(ticket, config.suiteWide);
  return tickets.flatMap((ticket, i) => {
    if (!wide(ticket)) return [];
    const dependents = dependentsOf(tickets, i), after = tickets.slice(i + 1).filter(later => !wide(later) && !dependents.has(lower(later.id))).map(later => later.id);
    return after.length ? [{ ticket: ticket.id, text: `changes what the whole test suite loads; place it after ${after.join(', ')}` }] : [];
  });
}

// What the archive says of the run a resumed patch was saved from; a patch at another place names no run.
const SAVED = /^(?:left|reviews\/held)\/([^/]+)\/([^/]+)\.patch$/;
function savedRun(instance, { resume }) {
  const [, runId, id] = (typeof resume === 'string' && SAVED.exec(resume)) || [];
  if (!RUN_ID.test(runId ?? '') || !TICKET_ID.test(id)) return null;
  const after = readJSON(join(instance, ARCHIVE, runId, 'after.json')), entry = intact(after, 'batch-closed') && after.runId === runId && Array.isArray(after.tickets) ? after.tickets.find(ticket => ticket?.id === id) : null;
  return entry ? { runId, entry, unverified: Array.isArray(after.findings) && after.findings.some(finding => finding?.code === 'VERIFICATION_FAILED') } : null;
}
function redRun(instance, ticket) {
  const run = savedRun(instance, ticket);
  if (run?.entry.verificationStatus === 'failed') return `its check failed in batch ${run.runId}`;
  return run?.entry.status === 'passed' && run.unverified ? `the kit's verification of batch ${run.runId} failed with it` : null;
}
function unfinishedRun(instance, ticket) {
  const run = savedRun(instance, ticket);
  return redRun(instance, ticket) ?? (run && run.entry.status !== 'passed' ? `it did not pass in batch ${run.runId}` : null);
}
const neededBy = (tickets, i) => tickets.slice(0, i).reduceRight((held, earlier) => (tickets.some(ticket => held.has(lower(ticket.id)) && (ticket.dependsOn ?? []).some(id => lower(id) === lower(earlier.id))) ? new Set([...held, lower(earlier.id)]) : held), new Set([lower(tickets[i].id)]));
function resumedRed(tickets, config, productRoot, instance) {
  const red = tickets.map(ticket => redRun(instance, ticket));
  return tickets.flatMap((ticket, i) => {
    if (!red[i]) return [];
    const needed = neededBy(tickets, i), before = tickets.slice(0, i).filter((earlier, n) => !red[n] && !needed.has(lower(earlier.id))).map(earlier => earlier.id);
    return before.length ? [{ ticket: ticket.id, text: `resumes ${plain(ticket.resume)}, and ${red[i]}: its patch is in the work tree from the start of the batch, so a test it leaves red can fail the tickets placed before it; place it before ${before.join(', ')}` }] : [];
  });
}

const listOfText = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
// A finding with `hint` stays a hint in refuse mode.
function resumedTogether(tickets, config, productRoot, instance, commands) {
  const held = tickets.map(ticket => ({ ticket, why: unfinishedRun(instance, ticket), runs: listOfText(ticket.verificationCommands ?? commands) })).filter(({ why }) => why);
  return held.flatMap((one, i) => held.slice(i + 1).map(other => {
    const shared = one.runs.filter(command => other.runs.includes(command)).map(plain);
    const pair = `resumes ${plain(one.ticket.resume)} (${one.why}), ${other.ticket.id} resumes ${plain(other.ticket.resume)} (${other.why})`, tree = 'every patch is in the work tree from the start of the batch, so the unfinished work of one can fail the check of the other';
    return shared.length ? { ticket: one.ticket.id, text: `${pair}, and both run ${shared.join(', ')}: ${tree} in any order: put them in separate batches, or give them verification commands that do not load each other's paths` }
      : { ticket: one.ticket.id, text: `${pair}, and they share no verification command: ${tree} when its command still loads the other's paths: put them in separate batches if it does`, hint: true };
  }));
}

const VAGUE = /\b(here|this folder|a later ticket|later batch|a follow-up)\b/i;
const DEICTIC = /\b(this|that) (folder|directory|file|document|page|section|table)\b|\b(here|above|below)\b/i;
const PATH = /[\w.-]\/[\w.-]/;
// A ticket id in prose: the kit's id form, with a digit, and a '#' or '-' that sets it apart from a plain word or a number.
const namesTicket = sentence => sentence.split(/[\s,;:()'"]+/).map(word => word.replace(/[.!?]+$/, ''))
  .some(word => TICKET_ID.test(word) && /\d/.test(word) && /[A-Za-z#]/.test(word) && /[#-]/.test(word));
const quotedIn = text => [...text.matchAll(/'([^']+)'|"([^"]+)"/g)].map(match => match[1] ?? match[2]);

function unnamedReference(tickets) {
  return tickets.flatMap(ticket => [
    ...proseOf(ticket).flatMap(text => text.split(/(?<=\.)\s+/)).filter(sentence => VAGUE.test(sentence) && !PATH.test(sentence) && !namesTicket(sentence))
      .map(sentence => ({ ticket: ticket.id, text: `points without a name: ${sentence}` })),
    ...proseOf({ acceptance: ticket.acceptance }).flatMap(quotedIn).filter(quoted => DEICTIC.test(quoted)).map(quoted => ({ ticket: ticket.id, text: `text to write points without a name: '${quoted}'` })),
  ]);
}

// A readFirst path that is no file of the product, unless an earlier ticket writes it: that ticket may create it.
// A draft is not validated yet: a path that is not a literal one of the product is before's to refuse, and is not looked up.
const reads = ticket => (Array.isArray(ticket.readFirst) ? ticket.readFirst.filter(literal) : []);
const writes = (ticket, path) => [...(ticket.paths ?? []), ...(Array.isArray(ticket.expectedPaths) ? ticket.expectedPaths : [])].some(grant => typeof grant === 'string' && (grant === path || grant.endsWith('/**') && path.startsWith(grant.slice(0, -2))));
// A path the kit cannot stat (a link loop, a closed folder), or one a link takes out of the product, is no file of the product.
function productFileStat(productRoot, path) {
  try { const real = realpathSync(join(productRoot, path)), stat = statSync(real); return real.startsWith(realpathSync(productRoot) + sep) && stat.isFile() ? stat : null; } catch { return null; }
}
const productFile = (productRoot, path) => productFileStat(productRoot, path) !== null;
const readFirstMissing = (tickets, config, productRoot) => tickets.flatMap((ticket, i) => reads(ticket)
  .filter(path => !productFile(productRoot, path) && !tickets.slice(0, i).some(earlier => writes(earlier, path)))
  .map(path => ({ ticket: ticket.id, text: `reads first ${path}, which is not a file of the product, and no earlier ticket of the batch writes it` })));

const READ_FIRST_LARGE_BYTES = 150000, LARGEST_NAMED = 3;
function readFirstLarge(tickets, config, productRoot) {
  const bytes = new Map([...new Set(tickets.flatMap(reads))].map(path => [path, productFileStat(productRoot, path)?.size ?? 0]));
  return tickets.flatMap(ticket => {
    const files = reads(ticket).map(path => ({ path, size: bytes.get(path) })), total = files.reduce((sum, { size }) => sum + size, 0);
    if (total <= READ_FIRST_LARGE_BYTES) return [];
    const largest = files.filter(({ size }) => size > 0).sort((a, b) => b.size - a.size).slice(0, LARGEST_NAMED).map(({ path, size }) => `${plain(path)} (${size})`);
    return [{ ticket: ticket.id, text: `reads first ${total} bytes, more than ${READ_FIRST_LARGE_BYTES}; the largest: ${largest.join(', ')}. Drop a file the ticket does not need, or say in the goal which part of a large file matters` }];
  });
}

// An acceptance item that says only that no other file changes: the kit commits no write outside the ticket's paths, and a
// checker cannot prove a negative over the whole product, so the item would hold the ticket as unproven.
const NOTHING_ELSE = /^(?:no other (?:files?|paths?) (?:is |are |gets? )?(?:changes?|changed|modified|touched|edited|written)|nothing else (?:is |gets )?(?:changes?|changed|modified|touched))\.?$/i;
const nothingElseItems = ticket => (Array.isArray(ticket.acceptance) ? ticket.acceptance : []).flatMap((item, i) => typeof item === 'string' && NOTHING_ELSE.test(item.trim()) ? [i + 1] : []);
const noOtherFile = tickets => tickets.flatMap(ticket => nothingElseItems(ticket).map(number => ({ ticket: ticket.id,
  text: `acceptance item ${number} says only that no other file changes: the kit proves that itself (a write outside the ticket's paths is not committed) and the checker cannot, so the item would hold the ticket as unproven: drop it` })));

// An acceptance item that rests on the worker's own runs or report, which no brief after the worker's holds. A product may have a
// worker of its own, so a run counts only next to a test or a control, and a report only with a result as its object.
const PROOF = '(?:(?:tests?|suites?)(?: (?:suites?|commands?|files?))?|controls?(?! (?:loop|plane|flow))|verification commands?)', OUTCOME = '(?:results?|outcomes?|outputs?|exit codes?)';
const THE = '(?:the |its |their |each |every |this |that |both )?', WITHIN = '(?:(?![.;]\\s)[^]){0,100}?';
const ELSEWHERE = '(?! (?:back )?to (?!the (?:PM|checker|reviewer|owner)\\b))';
// The hand-back of the worker under its other names: a product may print a summary of its own, so one counts only as the subject of what it says or as the last words of a clause.
const REPORT = '(?:(?:final|closing|written) )?(?:report|summary|hand-?back)', HAND_BACK = `(?:${REPORT}|(?:(?:final|closing|written) )?notes?)`, SAYS = '(?:(?:must|should|will|also) ){0,2}(?:lists?|names?|states?|says?|gives?|explains?|describes?|mentions?|contains?|includes?)\\b';
const WORKER_SHOWS = [
  `\\b(?:${PROOF}|negative control\\b${WITHIN}),? ?\\(?(?:is |are |was |were |be )?(?:re-?)?run (?:\\w+ ){0,3}by the worker\\b`,
  `\\b(?:${PROOF}|${OUTCOME}),? ?\\(?(?:is |are |was |were |be |as )?reported by the worker\\b${ELSEWHERE}`,
  `\\bthe worker (?:(?:must|should|will|has) )?report(?:s|ed)? (?:that )?${THE}(?:${OUTCOME}|(?:\\w+ )?${PROOF})\\b${ELSEWHERE}`,
  `\\bthe worker['\u2019]s report\\b`,
  `\\bthe worker['\u2019]s (?:${HAND_BACK} ${SAYS}|${REPORT}[.;,]?$)`,
  `\\b${HAND_BACK} (?:of|from|by) the worker ${SAYS}`,
  `\\bthe worker ${SAYS}${WITHIN}\\bin (?:its ${HAND_BACK}|the hand-?back)\\b`,
  `\\bthe hand-?back ${SAYS}`,
  `\\bpass(?:es|ed)?\\b${WITHIN}\\b(?:runs of the worker|the worker['\u2019]s (?:\\w+ ){0,2}runs)\\b`,
  `\\bthe worker\\b${WITHIN}\\b(?:re-?)?(?:runs?|ran) ${THE}(?:\\w+ )?${PROOF}\\b`,
].map(source => new RegExp(source, 'i'));
// Something said to be kept in the hand-back alone. It is asked for only in the form "is recorded in"; without the auxiliary, or
// after "that" or "which", the words describe data of a product with a worker of its own.
const KEPT_THERE = new RegExp(`\\b(?:recorded|stated|noted|listed|explained) in the worker['\u2019]s (${HAND_BACK})(?=[.;:,)]|\\s*$| (?:and|or|with|for|as|before|after|when|if)\\b)`, 'gi');
const AUXILIARY = '(?:is|are|was|were|be|been|being|gets?)', RELATIVE = '\\b(?:that|which) (?:(?:may|must|can|should|will|has|have) )?';
const ASKED = new RegExp(`(?<!${RELATIVE})\\b${AUXILIARY} (?:(?:also|\\w+ly) )?$`, 'i');
const OWN_CLAUSE = new RegExp(`(?<!${RELATIVE})\\b${AUXILIARY}\\b`, 'i');
const NEGATED = /\b(?:no|not|never|nothing|none|neither|nor|without|cannot)\b(?!-)|n['\u2019]t\b/i;
const DISPLAYS = /(?<!\b(?:the|an?|each|every|this|its) )\b(?:shows?|displays?|lists?|prints?|renders?|exports?)\b/i;
const CLAUSE_BREAK = /[.;:]\s|,? but |, (?:and|so|then) /i;
// The product shows the notes when they are in the object of its verb: "shows the hours recorded in", "lists those that are recorded in".
function shownByProduct(clause) {
  const parts = clause.split(DISPLAYS), object = parts.at(-1);
  return parts.length > 1 && (/^ that\b/i.test(object) || !OWN_CLAUSE.test(object));
}
// Unlike PATH, which "pass/fail" matches too: an extension, a slash at the end, or a path or folder of the ticket.
function namesPath(ticket, text) {
  const paths = listOfText(ticket.paths), folders = paths.map(path => path.replace(/[^/]*[*?[{].*$/, '')).filter(folder => folder.endsWith('/'));
  return paths.some(path => text.includes(path)) || text.split(/[\s,;:()'"`]+/).map(word => word.replace(/[.!?]+$/, ''))
    .some(word => /\w\/$|\/[^/]*\.\w+$/.test(word) || folders.some(folder => word.startsWith(folder)));
}
// `name`: the hand-back as the text calls it when it asks for something there. `rest`: the text without the sentences that speak of it and ask nothing of it.
function keptThere(ticket, text) {
  const named = namesPath(ticket, text), sentences = text.split(/(?<=[.?!;]\s)/).map(sentence => {
    const mentions = [...sentence.matchAll(KEPT_THERE)].map(found => ({ name: found[1], clause: sentence.slice(0, found.index).split(CLAUSE_BREAK).at(-1) }));
    if (!mentions.length) return { sentence };
    const open = mentions.filter(({ clause }) => !named && !NEGATED.test(clause) && !shownByProduct(clause));
    return open.length ? { sentence, name: open.find(({ clause }) => ASKED.test(clause))?.name } : { sentence: '' };
  });
  return { name: sentences.find(({ name }) => name)?.name, rest: sentences.map(({ sentence }) => sentence).join('') };
}
function restsOnWorker(ticket, text) {
  const { name, rest } = keptThere(ticket, text);
  return name !== undefined || WORKER_SHOWS.some(pattern => pattern.test(rest));
}
const workerShownItems = ticket => (Array.isArray(ticket.acceptance) ? ticket.acceptance : []).flatMap((item, i) => typeof item === 'string' && restsOnWorker(ticket, item) ? [i + 1] : []);
const shown = item => { const letters = [...plain(item)]; return letters.length > 120 ? `${letters.slice(0, 120).join('')}...` : letters.join(''); };
// The sentences of the goal that match, so that the hint quotes the one it means.
const workerShownGoal = ticket => (typeof ticket.goal === 'string' ? ticket.goal.split(/(?<=[.?!])\s+/) : []).filter(sentence => restsOnWorker(ticket, sentence));
function workerItem(ticket, number) {
  const item = ticket.acceptance[number - 1], { name } = keptThere(ticket, item), said = `acceptance item ${number} ("${shown(item)}")`;
  return name ? { ticket: ticket.id, text: `${said} asks for something in the worker's ${name}: the checker and the reviewers never receive what the worker writes there, so the item ends unproven and the ticket is not committed: ask for it in a file of the ticket's paths, or as a verification command of the ticket, or drop it` }
    : { ticket: ticket.id, text: `${said} rests on the worker's own runs or report: the checker proves an item by a command it ran or by file and line of the product, and neither it nor a reviewer receives the worker's report, so nothing downstream can show it and the item would hold the ticket as unproven or fail its review: write it as a verification command of the ticket whose exit shows it, or drop it`, hint: true };
}
const workerReport = tickets => tickets.flatMap(ticket => [...workerShownGoal(ticket).map(sentence => ({ ticket: ticket.id,
  text: `the goal ("${shown(sentence)}") rests on the worker's own runs or report: neither the checker nor a reviewer receives the worker's report, so nothing downstream can show it: write it as a verification command of the ticket whose exit shows it, or drop it`, hint: true })), ...workerShownItems(ticket).map(number => workerItem(ticket, number))]);

// A path the ticket's text deletes or moves and no field declares: only a declared one runs as a Git command, and a worker cannot delete a file.
// before refuses a goal or a clause over 4000 characters and a brief over 20000, so longer ones are not read: the patterns cost more than the length.
const FIELD_MAX = 4000, PROSE_MAX = 20000;
function undeclaredGone(ticket) {
  const prose = proseOf(ticket).filter(text => text.length <= FIELD_MAX);
  if (prose.reduce((sum, text) => sum + text.length, 0) > PROSE_MAX) return [];
  const paths = [...new Set([...listOfText(ticket.paths), ...listOfText(ticket.expectedPaths)])].filter(literal), nameOf = path => path.slice(path.lastIndexOf('/') + 1);
  const pathOf = word => {
    const path = word.replace(/^\.\//, ''), named = path.includes('.') ? paths.filter(entry => nameOf(entry) === path) : [];
    return literal(path) && writes(ticket, path) ? path : named.length === 1 ? named[0] : null;
  };
  const declared = [...listOfText(ticket.deletes), ...(Array.isArray(ticket.moves) ? ticket.moves : []).flatMap(move => [move?.from, move?.to])];
  const gone = prose.flatMap(text => goneIn(text, pathOf)).filter(({ path }) => !declared.includes(path)), seen = new Set();
  return gone.filter(({ path }) => !seen.has(path) && seen.add(path));
}
const GONE = {
  deletes: { said: 'deleted', verb: 'delete', entry: path => JSON.stringify(path) },
  moves: { said: 'moved or renamed', verb: 'move', entry: path => `{"from": ${JSON.stringify(path)}, "to": "<new path>"}` },
};
const undeclaredDelete = (tickets, config, productRoot) => tickets.flatMap(ticket => {
  const gone = undeclaredGone(ticket).filter(({ path }) => productFile(productRoot, path));
  return Object.entries(GONE).flatMap(([field, { said, verb, entry }]) => {
    const paths = gone.filter(found => found.field === field).map(({ path }) => plain(path));
    return paths.length ? [{ ticket: ticket.id, text: `says that ${paths.join(', ')} is ${said}, and no "${field}" entry declares it. A worker cannot ${verb} a file: it can only empty it, and the ticket then fails its check. Write "${field}": [${paths.map(entry).join(', ')}] in the ticket` }] : [];
  });
});

// `fallback`: the mode when the file names none. `applies`: whether the batch holds a ticket the rule judges. `when`: whether the
// rule is in the record at all, so that a batch without the field it reads seals the record it sealed before the rule existed.
const RULES = {
  'suite-order': { modes: MODES, fallback: config => (config.suiteWide ? 'hint' : 'off'), applies: (tickets, config) => tickets.some(ticket => suiteWide(ticket, config.suiteWide)), find: suiteOrder },
  'unnamed-reference': { modes: ['off', 'hint'], fallback: () => 'hint', applies: tickets => tickets.length > 0, find: unnamedReference },
  'read-first-missing': { modes: ['off', 'hint'], fallback: () => 'hint', when: tickets => tickets.some(ticket => reads(ticket).length), applies: (tickets, config, productRoot) => typeof productRoot === 'string' && isAbsolute(productRoot), find: readFirstMissing },
  'read-first-large': { modes: ['off', 'hint'], fallback: () => 'hint', when: tickets => tickets.some(ticket => reads(ticket).length), applies: (tickets, config, productRoot) => typeof productRoot === 'string' && isAbsolute(productRoot), find: readFirstLarge },
  'no-other-file': { modes: ['off', 'hint'], fallback: () => 'hint', when: tickets => tickets.some(ticket => nothingElseItems(ticket).length), applies: () => true, find: noOtherFile },
  'worker-report': { modes: MODES, fallback: () => 'hint', when: tickets => tickets.some(ticket => workerShownItems(ticket).length || workerShownGoal(ticket).length), applies: () => true, find: workerReport },
  'undeclared-delete': { modes: ['off', 'hint'], fallback: () => 'hint', when: tickets => tickets.some(ticket => undeclaredGone(ticket).length), applies: (tickets, config, productRoot) => typeof productRoot === 'string' && isAbsolute(productRoot), find: undeclaredDelete },
  'resumed-red': { modes: ['off', 'hint'], fallback: () => 'hint', when: tickets => tickets.some(ticket => ticket.resume !== undefined), applies: (tickets, config, productRoot, instance) => typeof instance === 'string', find: resumedRed },
  'resumed-together': { modes: MODES, fallback: () => 'refuse', when: tickets => tickets.filter(ticket => ticket.resume !== undefined).length > 1, applies: (tickets, config, productRoot, instance) => typeof instance === 'string', find: resumedTogether },
  'slow-command': { modes: ['off', 'hint'], fallback: () => 'hint', when: (tickets, instance, commands) => typeof instance === 'string' && commandsMeasured(tickets, instance, commands), applies: () => true, find: (tickets, config, productRoot, instance, commands) => slowCommands(tickets, instance, commands) },
};
export const RULE_NAMES = Object.keys(RULES);

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const keysWithin = (value, keys) => isObject(value) && Object.keys(value).every(key => keys.includes(key));
const listOf = (value, check) => Array.isArray(value) && value.length > 0 && value.every(check) && new Set(value).size === value.length;
const word = value => typeof value === 'string' && value.length > 0 && value.length <= 100 && value === value.trim();

// The configuration's problem in one sentence, or null.
function configProblem(config) {
  if (!keysWithin(config, ['schemaVersion', 'suiteWide', 'rules']) || config.schemaVersion !== 1) return 'it holds schemaVersion 1 and optionally suiteWide and rules, nothing else';
  const { suiteWide: wide, rules = {} } = config;
  if (wide !== undefined && (!keysWithin(wide, ['paths', 'words']) || !Object.keys(wide).length || (wide.paths !== undefined && !listOf(wide.paths, relativePath)) || (wide.words !== undefined && !listOf(wide.words, word))))
    return 'suiteWide holds paths (relative glob patterns, each once) and words (each once), each a non-empty list';
  if (!isObject(rules)) return `rules maps a rule (${RULE_NAMES.join(', ')}) to its mode`;
  for (const [name, mode] of Object.entries(rules)) {
    if (!Object.hasOwn(RULES, name)) return `${name} is not a plan check; the checks are ${RULE_NAMES.join(', ')}`;
    if (!RULES[name].modes.includes(mode)) return `${name} takes ${RULES[name].modes.slice(0, -1).join(', ')} or ${RULES[name].modes.at(-1)}`;
  }
  if (rules['suite-order'] && rules['suite-order'] !== 'off' && !wide) return 'suite-order needs suiteWide, the paths and words of a ticket that changes what the whole test suite loads';
  return null;
}

// The team's configuration, `{ config }`, or `{ problem }`; an absent file is the empty configuration.
export function loadPlanChecks(instance) {
  let text;
  try { text = readFileSync(join(instance, PLAN_CHECKS), 'utf8'); } catch (error) { if (error?.code === 'ENOENT') return { config: { schemaVersion: 1 } }; return { problem: `${PLAN_CHECKS} cannot be read (${error?.code ?? error?.message})` }; }
  let config; try { config = JSON.parse(text); } catch { return { problem: `${PLAN_CHECKS} is not valid JSON. Correct it, or remove it to run the checks with their default modes` }; }
  const problem = configProblem(config);
  return problem ? { problem: `${PLAN_CHECKS} is not valid: ${problem}. Correct it, or remove it to run the checks with their default modes` } : { config };
}

// Each rule's mode, whether it applied to these tickets and what it found: `{ <rule>: { mode, applied, findings: [{ ticket, text, hint? }] } }`.
// `productRoot`: the product's work tree, `instance`: the team's folder, when known; a rule that reads one does not apply without it.
// `commands`: the batch's verification commands, which a ticket that names none of its own runs.
export function runPlanChecks(drafted, config, productRoot, instance, commands) {
  const tickets = typeof instance === 'string' && typeof productRoot === 'string' && isAbsolute(productRoot) ? withPackageCommands({ instance, productRoot, tickets: drafted }) : drafted;
  return Object.fromEntries(Object.entries(RULES).filter(([, rule]) => !rule.when || rule.when(tickets, instance, commands)).map(([name, rule]) => {
    const mode = config.rules?.[name] ?? rule.fallback(config), applied = mode !== 'off' && rule.applies(tickets, config, productRoot, instance);
    return [name, { mode, applied, findings: applied ? rule.find(tickets, config, productRoot, instance, commands) : [] }];
  }));
}

const lines = (checks, mode) => Object.entries(checks).flatMap(([name, check]) => check.findings.filter(found => (found.hint ? 'hint' : check.mode) === mode).map(found => `${name} ${found.ticket}: ${found.text}`));
export const hintLines = checks => lines(checks, 'hint');
export const refusedLines = checks => lines(checks, 'refuse');

// For before: `{ checks }` to seal, and `refusal` when the configuration is malformed or a refuse rule found something.
export function planChecksOf({ instance, tickets, productRoot, commands }) {
  const loaded = loadPlanChecks(instance);
  if (loaded.problem) return { refusal: { reason: `${loaded.problem}. Nothing was started` } };
  const checks = runPlanChecks(tickets, loaded.config, productRoot, instance, commands), refused = refusedLines(checks);
  return { checks, ...(refused.length ? { refusal: { reason: `The plan checks refuse this batch: ${refused.join('; ')}. Reorder or rewrite the tickets; nothing was started`, code: REFUSED } } : {}) };
}

// A draft the rules can read: tickets, each with an id, a goal, acceptance, paths and, optionally, dependsOn.
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
export const draftReadable = draft => isObject(draft) && Array.isArray(draft.tickets) && draft.tickets.length > 0 && draft.tickets.every(ticket => isObject(ticket)
  && typeof ticket.id === 'string' && typeof ticket.goal === 'string' && strings(ticket.acceptance) && strings(ticket.paths) && (ticket.dependsOn === undefined || strings(ticket.dependsOn)));
