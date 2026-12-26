import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { checkItem } from '../dashboard/todo.mjs';
import { addTodo, keepOutOfGit, loadRecord, openItems, supersede, updateRecord } from '../dashboard/todo-store.mjs';
import { MODE_FILE, plain } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { setupDigest } from './setup.mjs';
import { limitsInForce } from './switch.mjs';
import { OUTPUT_LIMIT, decidedIn, limitIn, limitNow, observedAs, partsOf, raisedTo, remedyOf, sizeIn, sized } from './output-sizes.mjs';

// The steps a batch command prints that only the owner can run, each as an owner to-do. Contract: docs/dashboard.md, "Owner to-do".

const TERMINAL = 'In a terminal of your own (a ! command inside Claude Code is not one)';
const teamMode = (instance, args) => `cd ${shellWord(instance)} && node kit/scripts/team-mode.mjs ${args} --instance .`;
// The values travel in the command, in a file of its own outside the instance: nothing a later batch writes changes what a to-do applies.
const withFile = (instance, print, mode) => `cd ${shellWord(instance)} && (f=$(mktemp) && trap 'rm -f "$f"' EXIT INT && ${print} > "$f" && node kit/scripts/team-mode.mjs ${mode} "$f" --instance .)`;
const printed = value => `printf '%s\\n' ${shellWord(JSON.stringify(value))}`;
// Adds to the list as it stands when the owner runs it: a copy taken now would undo what the owner decides until then.
export const printAllowedWith = commands => console.log(JSON.stringify({ allowedCommands: [...new Set([...limitsInForce('.').allowedCommands ?? [], ...commands])] }));
const ADDED = `'import("./kit/src/router-worker/owner-step.mjs").then(kit => kit.printAllowedWith(process.argv.slice(1)))'`;
// Always in quotes: zsh expands a bare word that begins with "=".
const quoted = word => `'${word.replace(/'/g, `'\\''`)}'`;
const limitsNow = instance => JSON.parse(readFileSync(join(instance, MODE_FILE), 'utf8')).limits;
const each = commands => commands.map((command, i) => ({ text: `Read command ${i + 1} of ${commands.length}: ${plain(command)}` }));
const PROPOSED = 'limits-proposed', AUTHORIZATION = 'authorizationPerTicket';
// The authorization and the larger sizes may not be below an output allowance: read when the owner runs the command, so that no older
// value of them is applied.
const setIn = (limits, limit) => (value => Number.isSafeInteger(value) ? value : null)(limitIn(limits, limit));
// With no authorization set the command names none: the switch refuses a profile that does not hold its limits, in words.
// A to-do of a kit before the sizes gives none: its value is for every ticket.
export function printOutputAllowance(value, size = 'S') {
  const limits = limitsInForce('.'), authorization = setIn(limits, AUTHORIZATION);
  console.log(JSON.stringify({ [OUTPUT_LIMIT]: raisedTo(limits, size, value), ...(authorization === null ? {} : { [AUTHORIZATION]: Math.max(authorization, value) }) }));
}
const ALLOWANCE = `'import("./kit/src/router-worker/owner-step.mjs").then(kit => kit.printOutputAllowance(Number(process.argv[1]), process.argv[2]))'`;
const limitProposed = (instance, { limit, value, reason, inside = false, observed = value }, size = sizeIn(limit), remedy = size && remedyOf(limitsInForce(instance), size, observed)) => ({ source: { kind: PROPOSED, id: digest({ [limit]: value }) }, kind: 'decision',
  title: `Decide the change of the limit ${limit}`,
  why: 'Only the owner changes a limit, by a code typed at an interactive terminal.',
  blocks: [{ note: 'Nothing waits: the next batch runs under the limits as they are', waits: false }],
  decisions: [{ title: 'Change a limit of the team', now: `${limit} ${setIn(limitsInForce(instance), limit) ?? 'not set'}`, change: `${limit} ${value}`, recommend: 'yes',
    reason, ifRejected: `The limit stays as it is, and a batch like this one may ${inside ? 'come near' : 'reach'} it again${remedy ? `. ${remedy[0].toUpperCase()}${remedy.slice(1)}` : ''}` }],
  steps: [{ text: `If you accept, run this. ${TERMINAL}; the command is refused while a batch runs or is in review. It shows the change and asks for its code.${size ? ` The allowance of a size cannot be above that of a larger size, nor above ${AUTHORIZATION}: where one of them is lower, the command also raises it to the same value.` : ''}`,
    command: withFile(instance, size ? `node -e ${ALLOWANCE} -- ${value} ${size}` : printed({ [limit]: value }), 'limits') }] });

// `settle` also proposes from a use inside the authorization of a ticket: no limit was reached then. The share is rounded up: one above 80% never reads as 80%.
const usedOf = (runId, { limit, observed, current }) => limit === AUTHORIZATION && observed <= current
  ? { inside: true, reason: `Batch ${runId} used ${observed} of the ${current} authorized for a ticket (${Math.ceil(1000 * observed / current) / 10}%): that is inside the limit, and the kit proposes more above 80%; the value proposed is computed from that use` }
  : { observed, reason: `Batch ${runId} used ${observed} of ${observedAs(limit)}; the value proposed is computed from that use` };
// The limits a settlement proposes, each apart; the one another needs comes before it.
const wantedIn = ({ runId, limits }) => limits.map(entry => ({ ...entry, own: limitNow(entry.limit) })).flatMap(({ limit, own, observed, current, proposal }) => decidedIn(proposal).sort(([a], [b]) => (a === own) - (b === own))
  .map(([name, value]) => ({ limit: name, value, ...(name === own ? usedOf(runId, { limit, observed, current }) : { reason: `Batch ${runId} also proposes ${own} ${limitIn(sized(proposal), own)}, which cannot be above this limit` }) })));

const valuesOf = text => Object.fromEntries(partsOf(text).map(part => /^([\w.]+) ([1-9]\d*)$/.exec(part)).filter(match => Number.isSafeInteger(Number(match?.[2]))).map(([, limit, value]) => [limit, Number(value)]));
// The value of each limit a to-do proposes. An earlier kit put several limits in one; a value that is no whole number proposes nothing.
const valuesIn = todo => todo.source?.kind === PROPOSED ? valuesOf(todo.decisions?.[0].change) : {};
const highestOf = (todos, limit) => todos.filter(todo => valuesIn(todo)[limit]).sort((a, b) => valuesIn(b)[limit] - valuesIn(a)[limit])[0];
const isDeclined = todo => todo.outcomes?.[0]?.answer === 'no';
// An answer holds for the limit it was given on, which the to-do shows: once that limit changed, the owner is asked again.
// undefined: an earlier kit did not show the limit. null: it was shown as not set, and the answer holds for no limit.
function shownFor(todo, limit) {
  const shown = partsOf(todo.decisions[0].now).find(part => part.startsWith(`${limit} `));
  return shown ? valuesOf(shown)[limit] ?? null : undefined;
}
const saidOf = (todo, limit) => `the owner declined ${limit} ${valuesIn(todo)[limit]} in to-do ${todo.id}`;
// The declined to-do that covers a proposed value, or null. `limits`: those in force; without the one of `limit` no answer holds.
function coveredBy({ items, limits }, { limit, value }) {
  const force = setIn(limits, limit);
  if (force === null) return null;
  const holds = highestOf(items.filter(todo => isDeclined(todo) && (value <= force || [undefined, force].includes(shownFor(todo, limit)))), limit);
  return holds && value <= valuesIn(holds)[limit] ? holds : null;
}
// What the stops of a chain read: `declinedIn` gives the owner's answer to a proposed value in words, or null.
export const ownerAnswers = instance => ({ items: loadRecord(instance).items, limits: limitsInForce(instance) });
export const declinedIn = (answers, want) => (todo => todo && saidOf(todo, want.limit))(coveredBy(answers, want));
const numbers = todos => `to-do${todos.length > 1 ? 's' : ''} ${todos.map(todo => todo.id).join(', ')}`;

// A to-do stands for one value: a higher one closes it as superseded and opens another. A value the owner declined is not proposed again
// while the limit stays as it was, or when the limits in force reach it already.
const addProposed = (instance, wants, { limit, value }) => (record, item, now) => {
  const open = highestOf(openItems(record), limit), declined = highestOf(record.items.filter(isDeclined), limit), answer = declined && saidOf(declined, limit);
  const covered = coveredBy({ items: record.items, limits: limitsInForce(instance) }, { limit, value });
  if (covered) return { record, id: covered.id, added: false, said: `No owner to-do was recorded for ${limit} ${value}: ${saidOf(covered, limit)}` };
  if (open && value <= valuesIn(open)[limit]) return { record, id: open.id, added: false };
  const [decision] = item.decisions, lower = openItems(record).filter(todo => valuesIn(todo)[limit]);
  const { record: added, id } = addTodo(record, { ...item, decisions: [{ ...decision, reason: `${decision.reason}${answer ? `. Earlier answer: ${answer}` : ''}` }] }, now);
  const closed = lower.reduce((next, todo) => supersede(next, todo.id, id, now), added);
  const kept = lower.reduce((acc, todo) => keepOthers(instance, wants, todo, limit, acc, now), { record: closed, said: lower.length ? [`It replaces owner ${numbers(lower)}, now closed as superseded`] : [] });
  return { record: kept.record, id, added: true, said: kept.said.join('. ') };
};
// The other limits of a superseded to-do, each proposed again in its own, unless the limits in force reach the value already.
function keepOthers(instance, wants, todo, limit, start, now) {
  const force = limitsInForce(instance);
  return Object.entries(valuesIn(todo)).filter(([name, value]) => name !== limit && !(value <= limitIn(force, name))).reduce(({ record, said }, [name, value]) => {
    const want = wants.find(entry => entry.limit === name && entry.value >= value) ?? { limit: name, value, reason: `From to-do ${todo.id}: ${todo.decisions[0].reason}` };
    const next = addProposed(instance, wants, want)(record, checkItem(limitProposed(instance, want)), now), open = openItems(next.record).some(entry => entry.id === next.id);
    return { record: open ? supersede(next.record, todo.id, next.id, now) : next.record,
      said: [...said, ...(open ? [`${name} ${want.value} of to-do ${todo.id} is now owner to-do ${next.id}`] : []), ...(next.said ? [next.said] : [])] };
  }, start);
}

export const limitsNotConfirmed = instance => ({ instance, source: { kind: 'limits-not-confirmed', id: digest(limitsNow(instance)) }, kind: 'security',
  title: 'Confirm the limits of the team', why: `The limits in ${MODE_FILE} are not limits you confirmed, and only the owner decides them.`,
  blocks: [{ note: 'The batch commands that need confirmed limits' }],
  steps: [{ text: `Read "limits" in ${MODE_FILE}. If a value is not the one you want, put the limits to change in place of {} in the next command.` },
    { text: `Confirm them. ${TERMINAL}. {} keeps the limits as they stand and adds a missing one at its default.`, command: withFile(instance, printed({}), 'limits') }] });

export const commandsNotConfirmed = (instance, commands) => ({ instance, source: { kind: 'commands-not-confirmed', id: digest([...commands].sort()) }, kind: 'security',
  title: 'Confirm verification commands for the team', why: 'Workers run only the commands you confirmed, and the ones below are not among them.',
  blocks: [{ note: 'The batch that names these commands' }],
  steps: [...each(commands), { text: `If workers may run them, add them to the commands you confirmed. ${TERMINAL}. It shows the whole list before and after, and asks for its code.`, command: withFile(instance, `node -e ${ADDED} -- ${commands.map(quoted).join(' ')}`, 'limits') }] });

export const setupNotConfirmed = (instance, commands) => ({ instance, source: { kind: 'setup-not-confirmed', id: setupDigest(commands) }, kind: 'security',
  title: 'Confirm the setup commands of the next batch', why: 'A setup command runs only on your confirmation, for one batch.',
  blocks: [{ note: 'The batch that holds these setup commands' }],
  steps: [...each(commands), { text: `If the next batch may run them, confirm them. ${TERMINAL}.`, command: withFile(instance, printed({ commands }), 'setup') }] });

export const boundaryRebuild = instance => ({ instance, source: { kind: 'boundary-rebuild', id: 'write-boundary' }, kind: 'security',
  title: 'Rebuild the write boundary of the team', why: 'Its file is missing or was changed, and it is rebuilt only by a code typed at an interactive terminal.',
  blocks: [{ note: 'Every subagent write and shell command of the team' }],
  steps: [{ text: `Once the open batch, if there is one, is committed or aborted, rebuild it. ${TERMINAL}.`, command: teamMode(instance, 'boundary') }] });

// Records the step `build` gives and says so in one line for the PM; null when there is nothing to say. Never throws: a to-do that cannot be recorded changes nothing else.
export function recordOwnerStep(build) {
  try {
    const built = build();
    if (!built) return null;
    const { instance, add = addTodo, ...step } = built, item = checkItem(step), { id, added, said } = updateRecord(instance, record => {
      const { record: next, ...rest } = add(record, item, new Date().toISOString());
      return { record: next, said: rest };
    });
    if (!added) return said === undefined ? `Owner to-do ${id} already records this` : said;
    return [`The kit recorded this as owner to-do ${id}; tell the owner to send "todo ${id}: ${item.kind === 'decision' ? 'accept' : 'done'}" once it is done${item.kind === 'decision' ? `, or "todo ${id}: 1=no"` : ''}`, ...(said ? [said] : []), ...keepOutOfGit(instance)].join('. ');
  } catch (error) { return `The owner to-do could not be recorded (${causeOf(error)}): add it by hand with owner-todo.mjs add`; }
}
function causeOf(error) { try { return String(error?.message ?? error).split(':')[0] || 'no reason given'; } catch { return 'no reason given'; } }

// What a command prints beside its result, never in it: a sealed record is the same whatever became of the to-do.
export const toldOwner = steps => (lines => lines.length ? { ownerTodo: lines } : {})(steps.filter(Boolean).map(recordOwnerStep).filter(Boolean));

const limitSteps = (record, instance) => (wants => wants.map(want => () => ({ instance, add: addProposed(instance, wants, want), ...limitProposed(instance, want) })))(wantedIn(record));
const boundarySteps = (lost, instance) => lost ? [() => boundaryRebuild(instance)] : [];
const STEPS = {
  'batch-closed': (record, instance) => [...boundarySteps(!record.boundaryClosed, instance), ...limitSteps(record, instance)],
  'batch-settled': limitSteps,
  'batch-aborted': (record, instance) => boundarySteps(record.boundary === 'not-restored', instance),
  'batch-archived-without-commit': (record, instance) => boundarySteps(record.boundary === 'not-restored', instance),
};
// The owner steps a sealed record names, recorded once the record is kept. A refusal carries its own.
export const stepsNamedIn = (record, instance) => STEPS[record.stage]?.(record, instance) ?? [];
export const ownerStepsOf = (record, instance) => toldOwner(stepsNamedIn(record, instance));
