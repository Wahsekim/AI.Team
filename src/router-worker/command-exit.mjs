import { judgesShell, callIds } from './write-boundary.mjs';

// The exit code of each shell command a worker of the team runs, as the runtime reports it after the call. It is recorded
// and reported, never judged: a missing exit means "not recorded", neither a pass nor a failure, and nothing is held on it.
const EXIT_LINE = /^Exit code (\d{1,9})$/;

// The failure text of a command that ran and exited starts with the line `Exit code N`; the rest is display text.
const failedExit = text => { const code = typeof text === 'string' ? EXIT_LINE.exec(text.split('\n', 1)[0].trim())?.[1] : undefined; return code === undefined ? null : Number(code); };

// A result that says the command ended and the runtime read nothing into its return code. One moved to the background
// has not ended, and one whose return code the runtime interpreted may not have exited 0.
const ended = response => response !== null && typeof response === 'object' && response.backgroundTaskId === undefined && response.returnCodeInterpretation === undefined;

const INTERRUPTED = Object.freeze({ exit: null, interrupted: true });

// PostToolUse follows a call the runtime does not report as failed; where it sends a failed call through it, `tool_response`
// is the failure text. PostToolUseFailure carries no exit field: its `error` is that text.
function exitOf(input) {
  if (input.hook_event_name === 'PostToolUse') return input.tool_response?.interrupted === true ? INTERRUPTED : { exit: typeof input.tool_response === 'string' ? failedExit(input.tool_response) : ended(input.tool_response) ? 0 : null };
  if (input.hook_event_name !== 'PostToolUseFailure') return null;
  return input.is_interrupt === true ? INTERRUPTED : { exit: failedExit(input.error) };
}

// One log line for a Bash call whose shell the write boundary judges; null for any other call or an unreadable input.
// The line holds no command text and no output.
export function exitEntry({ input, boundary, at }) {
  if (!input || typeof input !== 'object' || input.tool_name !== 'Bash' || typeof input.tool_use_id !== 'string' || !judgesShell(boundary, input.agent_type)) return null;
  const result = exitOf(input);
  return result && { at, tool: 'Bash', agentType: input.agent_type, ...callIds(input), event: 'exit', ...result };
}

// Per verification command, the checker's approved runs in order, each with the agent that ran it and its exit, paired by tool
// call id; null where none was recorded. `recorded` is false for a batch an earlier kit opened, whose hook recorded no exit.
export function checkExitsOf({ commands, runs, exits, recorded }) {
  const byCall = new Map(recorded ? exits.filter(entry => typeof entry.toolUseId === 'string').map(entry => [entry.toolUseId, Number.isSafeInteger(entry.exit) ? entry.exit : null]) : []);
  return commands.map(command => ({ command, runs: runs.filter(run => run.command === command).map(run => ({ agentId: typeof run.agentId === 'string' ? run.agentId : null, exit: byCall.get(run.toolUseId) ?? null })) }));
}

const NOTE = 'the checker call that passed this ticket last ran this command with an exit other than 0, as the hook recorded it. Information for the owner: nothing is held on it';
// For the settlement: each passed ticket and verification command of it whose last recorded exit, among the runs of the ticket's
// last checker call, was not 0. A run the hook tied to no agent, or to another call, says nothing about the ticket.
// null when the close record carries no exits (a batch an earlier kit closed): not recorded.
export function exitNotes({ batch, after, calls }) {
  if (!Array.isArray(after.checkExits?.commands)) return null;
  const passed = new Set(after.tickets.filter(ticket => ticket.status === 'passed').map(ticket => ticket.id));
  return batch.tickets.filter(ticket => passed.has(ticket.id)).flatMap(ticket => {
    const checker = calls.filter(call => call.ticket === ticket.id && call.duty === 'check').at(-1)?.agentId;
    if (typeof checker !== 'string') return [];
    return (ticket.verificationCommands ?? batch.verificationCommands).flatMap(command => {
      const runs = after.checkExits.commands.find(entry => entry.command === command)?.runs, lastExit = (Array.isArray(runs) ? runs : []).filter(run => run.agentId === checker && run.exit !== null).at(-1)?.exit;
      return lastExit !== undefined && lastExit !== 0 ? [{ ticket: ticket.id, command, lastExit, note: NOTE }] : [];
    });
  });
}
