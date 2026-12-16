// The large-output hook (PostToolUse, matcher Bash|Read) in a team's settings: added by the switch into Router/Worker
// mode and by scripts/install-team-hooks.mjs, removed by the switch back. The team's other hooks are kept.
export const PRINT_HOOK = 'scripts/hooks/pm-large-output.mjs';
const EVENT = 'PostToolUse';
const MATCHER = 'Bash|Read';
const BASH_LIMIT = 10000;
const READ_LIMIT = 40000;
const FIXES = {
  Bash: { limit: BASH_LIMIT, bound: 'bound the shell output (head, cut -c, grep -c, a count)' },
  Read: { limit: READ_LIMIT, bound: 'read a part with offset and limit' },
};

// The note for the PM after a large result; null for a subagent's call, another tool or a result within the limit.
export function printNote(input) {
  const fix = typeof input?.agent_type === 'string' ? null : FIXES[input?.tool_name];
  const size = input?.tool_response === undefined ? 0 : JSON.stringify(input.tool_response).length;
  if (!fix || size <= fix.limit) return null;
  return `This ${input.tool_name} result is ${size} characters and stays in the PM session's context: next time ${fix.bound}, or give long reading to a worker and keep its conclusion. `
    + 'Long text for the owner goes to a file, and the reply gives its path and a summary.';
}

const ours = hook => /[\\/]pm-large-output\.mjs"$/.test(hook?.command ?? '');
const holdsOurs = entry => Array.isArray(entry?.hooks) && entry.hooks.some(ours);
const entryFor = hookPath => ({ matcher: MATCHER, hooks: [{ type: 'command', command: `node "${hookPath}"` }] });

// The entries without our hook; an entry that held only ours goes with it.
const withoutOurs = entries => entries.map(entry => (holdsOurs(entry) ? { ...entry, hooks: entry.hooks.filter(hook => !ours(hook)) } : entry))
  .filter((entry, i) => !holdsOurs(entries[i]) || entry.hooks.length > 0);

export const hasPrintHook = (settings, hookPath) => (settings.hooks?.[EVENT] ?? [])
  .some(entry => entry?.matcher === MATCHER && entry.hooks?.some(hook => hook?.command === `node "${hookPath}"`));

export const withPrintHook = (settings, hookPath) => ({ ...settings, hooks: { ...settings.hooks, [EVENT]: [...withoutOurs(settings.hooks?.[EVENT] ?? []), entryFor(hookPath)] } });

export function withoutPrintHook(settings) {
  const entries = settings.hooks?.[EVENT] ?? [];
  if (!entries.some(holdsOurs)) return settings;
  const { [EVENT]: _, ...otherHooks } = settings.hooks, kept = withoutOurs(entries), { hooks, ...rest } = settings;
  const nextHooks = kept.length ? { ...otherHooks, [EVENT]: kept } : otherHooks;
  return Object.keys(nextHooks).length ? { ...rest, hooks: nextHooks } : rest;
}
