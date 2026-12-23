import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { checkItem } from '../dashboard/todo.mjs';
import { addTodo, keepOutOfGit, updateRecord } from '../dashboard/todo-store.mjs';
import { MODE_FILE, plain } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { setupDigest } from './setup.mjs';
import { limitsInForce } from './switch.mjs';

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
const proposalOf = reached => Object.assign({}, ...reached.map(entry => entry.proposal ?? {}));
const valuesOf = proposal => Object.entries(proposal).map(([limit, value]) => `${limit} ${value}`).join(', ');

const limitsProposed = (instance, { runId, limits: reached }) => { const proposal = proposalOf(reached), limits = limitsNow(instance); return { instance, source: { kind: 'limits-proposed', id: digest(proposal) }, kind: 'decision',
  title: `Decide the change of limits proposed by batch ${runId}`,
  why: 'Only the owner changes a limit, by a code typed at an interactive terminal.',
  blocks: [{ note: 'Nothing waits: the next batch runs under the limits as they are' }],
  decisions: [{ title: 'Change the limits of the team', now: valuesOf(Object.fromEntries(Object.keys(proposal).map(limit => [limit, limits[limit]]))), change: valuesOf(proposal), recommend: 'yes',
    reason: `Batch ${runId} reached or nearly reached these limits; each value proposed is computed from what it used`, ifRejected: 'The limits stay as they are, and a batch like this one may reach them again' }],
  steps: [{ text: `If you accept, run this. ${TERMINAL}; the command is refused while a batch runs or is in review. It shows the change and asks for its code.`, command: withFile(instance, printed(proposal), 'limits') }] }; };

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

// Records the step `build` gives and says so in one line for the PM. Never throws: a to-do that cannot be recorded changes nothing else.
export function recordOwnerStep(build) {
  try {
    const { instance, ...step } = build(), item = checkItem(step), { id, added } = updateRecord(instance, record => {
      const { record: next, ...rest } = addTodo(record, item, new Date().toISOString());
      return { record: next, said: rest };
    });
    if (!added) return `Owner to-do ${id} already records this`;
    return [`The kit recorded this as owner to-do ${id}; tell the owner to send "todo ${id}: ${item.kind === 'decision' ? 'accept' : 'done'}" once it is done${item.kind === 'decision' ? `, or "todo ${id}: 1=no"` : ''}`, ...keepOutOfGit(instance)].join('. ');
  } catch (error) { return `The owner to-do could not be recorded (${causeOf(error)}): add it by hand with owner-todo.mjs add`; }
}
function causeOf(error) { try { return String(error?.message ?? error).split(':')[0] || 'no reason given'; } catch { return 'no reason given'; } }

// What a command prints beside its result, never in it: a sealed record is the same whatever became of the to-do.
export const toldOwner = steps => (named => named.length ? { ownerTodo: named.map(recordOwnerStep) } : {})(steps.filter(Boolean));

const limitSteps = (record, instance) => Object.keys(proposalOf(record.limits)).length ? [() => limitsProposed(instance, record)] : [];
const boundarySteps = (lost, instance) => lost ? [() => boundaryRebuild(instance)] : [];
const STEPS = {
  'batch-closed': (record, instance) => [...boundarySteps(!record.boundaryClosed, instance), ...limitSteps(record, instance)],
  'batch-settled': limitSteps,
  'batch-aborted': (record, instance) => boundarySteps(record.boundary === 'not-restored', instance),
  'batch-archived-without-commit': (record, instance) => boundarySteps(record.boundary === 'not-restored', instance),
};
// The owner steps a sealed record names, recorded once the record is kept. A refusal carries its own.
export const ownerStepsOf = (record, instance) => toldOwner(STEPS[record.stage]?.(record, instance) ?? []);
