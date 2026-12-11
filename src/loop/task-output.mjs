// The harness's task output file holds the engine's return under `result`, beside keys the engine never returns.
const TASK_OUTPUT = ['summary', 'agentCount', 'logs', 'result', 'workflowProgress', 'totalTokens', 'totalToolCalls'];

// The engine's return, from either that file or the return alone; `refused` names a file that is neither.
export function engineReturn(value, file) {
  const wrapped = TASK_OUTPUT.filter(key => Object.hasOwn(value ?? {}, key));
  if (!wrapped.length) return { result: value };
  if (wrapped.length === TASK_OUTPUT.length && value.result && typeof value.result === 'object' && !Array.isArray(value.result)) return { result: value.result };
  return { refused: `${file} has ${wrapped.join(', ')} but is neither the engine's return nor a whole task output file of the harness (keys ${TASK_OUTPUT.join(', ')}, the return as the object under result): pass the task output file as the harness wrote it, or the engine's return alone` };
}
