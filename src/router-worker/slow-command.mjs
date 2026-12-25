import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { COMMAND_LIMIT_MS } from './compile.mjs';
import { LOG_FILE } from './write-boundary.mjs';
import { plain } from './batch-files.mjs';

const SLOW_COMMAND_MS = 300000, TAIL_BYTES = 4 * 1024 * 1024;
const seconds = ms => Math.floor(ms / 1000);
const parsed = line => { try { const entry = JSON.parse(line); return entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : null; } catch { return null; } };
const time = entry => typeof entry.at === 'string' ? Date.parse(entry.at) : NaN;
const isExit = entry => entry.event === 'exit';
const isRun = entry => !isExit(entry) && entry.tool === 'Bash' && entry.decision === 'approve' && typeof entry.command === 'string';
const callOf = entry => typeof entry.toolUseId === 'string' && typeof entry.agentId === 'string' ? JSON.stringify([entry.agentId, entry.toolUseId]) : undefined;

// The kit only appends to the log, and a command's last run stands near its end.
function tailOf(path) {
  let file;
  try {
    file = openSync(path, 'r');
    const { size } = fstatSync(file), bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(file, bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString('utf8');
  } catch { return ''; /* no batch ran here */ } finally { if (file !== undefined) closeSync(file); }
}

function measured(run, exit) {
  const ms = time(exit) - time(run);
  return ms >= 0 ? { ms, ended: exit.interrupted === true ? undefined : Number.isSafeInteger(exit.exit) } : {};
}

// The checker's last started run of each command in the hook's log: `ms` until its call returned and `ended`, whether an exit code
// was recorded; `{}` when the log does not say. Only the checker's approved calls carry a command (logEntry of write-boundary.mjs).
function lastRuns(instance) {
  const entries = tailOf(join(instance, LOG_FILE)).split('\n').map(parsed).filter(Boolean);
  const calls = Map.groupBy(entries.filter(entry => callOf(entry) && (isExit(entry) || isRun(entry))), callOf);
  const lastExitOf = new Map(entries.flatMap((entry, i) => isExit(entry) && callOf(entry) && Number.isFinite(time(entry)) ? [[entry.agentId, i]] : []));
  return new Map(entries.flatMap((entry, i) => {
    if (!isRun(entry)) return [];
    const [first, exit, ...more] = calls.get(callOf(entry)) ?? [];
    // An id the log holds for more than one run and one exit pairs nothing. Without its own exit line a run counts as not ended
    // only when its own agent recorded an exit later: the exit hook worked, and that agent went on.
    if (exit) return [[entry.command, first === entry && isExit(exit) && !more.length ? measured(entry, exit) : {}]];
    return [[entry.command, first === entry && i < (lastExitOf.get(entry.agentId) ?? -1) ? { ended: false } : {}]];
  }));
}

// What a call stopped at its limit leaves as its exit: none, or that of a killed command.
const KILLED = [null, 124, 137, 143];
// The commands of which every run that did not exit 0 lasted to the limit of a worker's call. `runs`, `exits`: the checker's, as hookSeen gives them.
export function stoppedAtLimit(runs, exits) {
  const calls = Map.groupBy([...runs, ...exits].filter(callOf), callOf);
  const exitOf = run => { const [first, exit, ...more] = calls.get(callOf(run)) ?? []; return first === run && exit && isExit(exit) && !more.length ? exit : undefined; };
  const stopped = run => { const exit = exitOf(run); return exit !== undefined && exit.interrupted !== true && KILLED.includes(exit.exit) && measured(run, exit).ms >= COMMAND_LIMIT_MS; };
  const failed = runs.filter(run => exitOf(run)?.exit !== 0);
  return [...Map.groupBy(failed, run => run.command)].filter(([, own]) => own.every(stopped)).map(([command]) => command);
}

const FIX = `A worker's call ends at ${seconds(COMMAND_LIMIT_MS)} s, and a command that has not ended by then cannot pass: split it into several commands, or narrow it`;
function problemOf({ ms, ended }) {
  if (ms >= SLOW_COMMAND_MS) return ended ? `took ${seconds(ms)} s` : `returned after ${seconds(ms)} s with no exit code recorded`;
  return ended === false ? 'has no exit code recorded: it may not have ended inside the worker\'s call' : null;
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
