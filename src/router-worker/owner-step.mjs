import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { checkItem } from '../dashboard/todo.mjs';
import { addTodo, keepOutOfGit, updateRecord } from '../dashboard/todo-store.mjs';
import { MODE_FILE, plain } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { setupDigest } from './setup.mjs';

// The steps a batch command prints that only the owner can run, each as an owner to-do. Contract: docs/dashboard.md, "Owner to-do".

const TERMINAL = 'In a terminal of your own (a ! command inside Claude Code is not one)';
const teamMode = (instance, args) => `cd ${shellWord(instance)} && node kit/scripts/team-mode.mjs ${args} --instance .`;
// The values travel in the command: a later batch that writes a file cannot change what this to-do applies.
const withFile = (instance, name, value, mode) => `cd ${shellWord(instance)} && printf '%s\\n' ${shellWord(JSON.stringify(value))} > ${name} && node kit/scripts/team-mode.mjs ${mode} ${name} --instance .`;
const valuesOf = proposal => Object.entries(proposal).map(([limit, value]) => `${limit} ${value}`).join(', ');

// `file`: the proposal file the command printed names, or none when the values go in the command.
export const limitsProposed = ({ instance, runId, proposal, limits, file }) => ({ instance, source: { kind: 'limits-proposed', id: digest(proposal) }, kind: 'decision',
  title: `Decide the change of limits proposed by batch ${runId}`,
  why: 'Only the owner changes a limit, by a code typed at an interactive terminal.',
  blocks: [{ note: 'Nothing waits: the next batch runs under the limits as they are' }],
  decisions: [{ title: 'Change the limits of the team', now: valuesOf(Object.fromEntries(Object.keys(proposal).map(limit => [limit, limits[limit]]))), change: valuesOf(proposal), recommend: 'yes',
    reason: `Batch ${runId} reached or nearly reached these limits; each value proposed is computed from what it used`, ifRejected: 'The limits stay as they are, and a batch like this one may reach them again' }],
  steps: [{ text: `If you accept, run this. ${TERMINAL}; the command is refused while a batch runs or is in review. It shows the change and asks for its code${file ? `; if it shows other values than the ones above, a later batch replaced ${file}: do not type the code` : ''}.`,
    command: file ? teamMode(instance, `limits ${file}`) : withFile(instance, 'LIMITS.settled.json', proposal, 'limits') }] });

export const limitsNotConfirmed = instance => ({ instance, source: { kind: 'limits-not-confirmed', id: digest(JSON.parse(readFileSync(join(instance, MODE_FILE), 'utf8')).limits) }, kind: 'security',
  title: 'Confirm the limits of the team', why: `The limits in ${MODE_FILE} are not limits you confirmed, and only the owner decides them.`,
  blocks: [{ note: 'The batch commands that need confirmed limits' }],
  steps: [{ text: `Read "limits" in ${MODE_FILE}. If a value is not the one you want, put the limits to change in place of {} in the next command.` },
    { text: `Confirm them. ${TERMINAL}. {} keeps the limits as they stand and adds a missing one at its default.`, command: withFile(instance, 'LIMITS.confirm.json', {}, 'limits') }] });

export const commandsNotConfirmed = (instance, commands, allowed) => ({ instance, source: { kind: 'commands-not-confirmed', id: digest([...commands].sort()) }, kind: 'security',
  title: 'Confirm verification commands for the team', why: `Workers run only the commands you confirmed, and these are not among them: ${commands.map(plain).join(' | ')}`,
  blocks: [{ note: 'The batch that names these commands' }],
  steps: [{ text: `If workers may run them, confirm the whole list. ${TERMINAL}.`, command: withFile(instance, 'LIMITS.commands.json', { allowedCommands: [...allowed, ...commands] }, 'limits') }] });

export const setupNotConfirmed = (instance, commands) => ({ instance, source: { kind: 'setup-not-confirmed', id: setupDigest(commands) }, kind: 'security',
  title: 'Confirm the setup commands of the next batch', why: `A setup command runs only on your confirmation, for one batch: ${[...new Set(commands)].map(plain).join(' | ')}`,
  blocks: [{ note: 'The batch that holds these setup commands' }],
  steps: [{ text: `If the next batch may run them, confirm them. ${TERMINAL}.`, command: withFile(instance, 'SETUP.confirm.json', { commands: [...new Set(commands)] }, 'setup') }] });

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
  } catch (error) { return `The owner to-do could not be recorded (${String(error?.message ?? error).split(':')[0]}): add it by hand with owner-todo.mjs add`; }
}
// The text of a refusal, with what became of its owner step when it names one.
export const refusalText = error => error.ownerStep ? `${error.message}. ${recordOwnerStep(error.ownerStep)}` : error.message;
