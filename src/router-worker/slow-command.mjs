import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMAND_LIMIT_MS } from './compile.mjs';
import { LOG_FILE } from './write-boundary.mjs';
import { plain } from './batch-files.mjs';

const SLOW_COMMAND_MS = 300000;
const seconds = ms => Math.floor(ms / 1000);
const parsed = line => { try { return JSON.parse(line); } catch { return null; } };

// The checker's last started run of each command in the hook's log: `ms` until its call returned and `ended`, whether an exit was
// recorded; `{}` when neither is known. Only the checker's approved calls carry a command (logEntry of write-boundary.mjs).
function lastRuns(instance) {
  let log = '';
  try { log = readFileSync(join(instance, LOG_FILE), 'utf8'); } catch { /* no batch ran here */ }
  const lines = log.split('\n').map(parsed), isExit = line => line?.event === 'exit';
  const exits = new Map(lines.filter(line => isExit(line) && typeof line.toolUseId === 'string').map(line => [line.toolUseId, line])), lastExit = lines.findLastIndex(isExit);
  return new Map(lines.flatMap((line, i) => {
    if (!line || isExit(line) || line.tool !== 'Bash' || line.decision !== 'approve' || typeof line.command !== 'string') return [];
    const exit = exits.get(line.toolUseId);
    // Without its own exit line a run counts as not ended only when a later one shows that the exit hook works and the batch went on.
    if (!exit) return [[line.command, typeof line.toolUseId === 'string' && i < lastExit ? { ended: false } : {}]];
    return [[line.command, { ms: Date.parse(exit.at) - Date.parse(line.at), ended: exit.interrupted === true ? undefined : Number.isSafeInteger(exit.exit) }]];
  }));
}

const FIX = `A worker's call ends at ${seconds(COMMAND_LIMIT_MS)} s, and a command that has not ended by then cannot pass: split it into several commands, or narrow it`;
function problemOf({ ms, ended }) {
  if (ms >= SLOW_COMMAND_MS) return ended ? `took ${seconds(ms)} s` : `had not ended after ${seconds(ms)} s`;
  return ended === false ? 'has no exit recorded: it did not end in the worker\'s call, or was cut off' : null;
}

// The tickets that run each command, by command: a draft is not validated yet.
function runnersOf(tickets, commands) {
  const pairs = tickets.flatMap(ticket => [ticket.verificationCommands ?? commands].filter(Array.isArray).flat().filter(command => typeof command === 'string').map(command => [command, ticket.id]));
  return Map.groupBy(pairs, ([command]) => command);
}
export function slowCommands(tickets, instance, commands) {
  const last = lastRuns(instance);
  return [...runnersOf(tickets, commands)].flatMap(([command, pairs]) => {
    const problem = problemOf(last.get(command) ?? {}), [first, ...others] = new Set(pairs.map(([, id]) => id));
    return problem ? [{ ticket: first, text: `the checker's last recorded run of "${plain(command)}" ${problem}. ${FIX}${others.length ? `. ${others.join(', ')} ${others.length === 1 ? 'runs' : 'run'} it too` : ''}` }] : [];
  });
}
export function commandsMeasured(tickets, instance, commands) {
  const last = lastRuns(instance);
  return [...runnersOf(tickets, commands).keys()].some(command => last.has(command));
}
