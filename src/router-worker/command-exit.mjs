import { judgesShell, callIds } from './write-boundary.mjs';

// The exit code of each shell command a worker of the team runs, as the runtime reports it after the call. It is recorded
// and reported, never judged: a missing exit means "not recorded", neither a pass nor a failure, and nothing is held on it.
const EXIT_LINE = /^Exit code (\d{1,9})$/;

// The failure text of a command that ran and exited starts with the line `Exit code N`; the rest is display text.
const failedExit = text => { const code = typeof text === 'string' ? EXIT_LINE.exec(text.split('\n', 1)[0].trim())?.[1] : undefined; return code === undefined ? null : Number(code); };

// PostToolUse follows a command that succeeded; where the runtime sends a failed call through it, `tool_response` is the
// failure text. PostToolUseFailure carries no exit field: its `error` is that text.
function exitOf(input) {
  if (input.hook_event_name === 'PostToolUse') return { exit: typeof input.tool_response === 'string' ? failedExit(input.tool_response) : 0 };
  if (input.hook_event_name !== 'PostToolUseFailure') return null;
  return input.is_interrupt === true ? { exit: null, interrupted: true } : { exit: failedExit(input.error) };
}

// One log line for a Bash call whose shell the write boundary judges; null for any other call or an unreadable input.
// The line holds no command text and no output.
export function exitEntry({ input, boundary, at }) {
  if (!input || typeof input !== 'object' || input.tool_name !== 'Bash' || typeof input.tool_use_id !== 'string' || !judgesShell(boundary, input.agent_type)) return null;
  const result = exitOf(input);
  return result && { at, tool: 'Bash', agentType: input.agent_type, ...callIds(input), event: 'exit', ...result };
}

// Per verification command, the exits of the checker's approved runs in order, paired by tool call id; null where none was
// recorded. `recorded` is false for a batch an earlier kit opened, whose hook recorded no exit.
export function checkExitsOf({ commands, runs, exits, recorded }) {
  const byCall = new Map(recorded ? exits.filter(entry => typeof entry.toolUseId === 'string').map(entry => [entry.toolUseId, Number.isSafeInteger(entry.exit) ? entry.exit : null]) : []);
  return commands.map(command => ({ command, exits: runs.filter(run => run.command === command).map(run => byCall.get(run.toolUseId) ?? null) }));
}

const NOTE = 'the last exit of this command the hook recorded in the batch was not 0 while a ticket that verifies with it passed; the checker\'s verdict and the command disagree. Information for the owner: nothing is held on it';
// For the settlement: each verification command whose last recorded exit was not 0 while a ticket that verifies with it passed.
// null when the close record carries no exits (a batch an earlier kit closed): not recorded.
export function exitNotes({ batch, after }) {
  if (!Array.isArray(after.checkExits?.commands)) return null;
  const passed = new Set(after.tickets.filter(ticket => ticket.status === 'passed').map(ticket => ticket.id));
  return after.checkExits.commands.flatMap(({ command, exits }) => {
    const lastExit = exits.filter(exit => exit !== null).at(-1);
    const tickets = batch.tickets.filter(ticket => passed.has(ticket.id) && (ticket.verificationCommands ?? batch.verificationCommands).includes(command)).map(ticket => ticket.id);
    return lastExit !== undefined && lastExit !== 0 && tickets.length ? [{ command, lastExit, tickets, note: NOTE }] : [];
  });
}
