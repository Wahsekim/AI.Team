// The owner-todo hook (UserPromptSubmit) in a team's settings: added by the switch into Router/Worker mode and by
// scripts/install-team-hooks.mjs, removed by the switch back. The team's other hooks are kept.
export const TODO_HOOK = 'scripts/hooks/owner-todo-answer.mjs';
const EVENT = 'UserPromptSubmit';

const ours = hook => /[\\/]owner-todo-answer\.mjs"$/.test(hook?.command ?? '');
const holdsOurs = entry => Array.isArray(entry?.hooks) && entry.hooks.some(ours);
const entryFor = hookPath => ({ hooks: [{ type: 'command', command: `node "${hookPath}"` }] });

// The entries without our hook; an entry that held only ours goes with it.
const withoutOurs = entries => entries.map(entry => (holdsOurs(entry) ? { ...entry, hooks: entry.hooks.filter(hook => !ours(hook)) } : entry))
  .filter((entry, i) => !holdsOurs(entries[i]) || entry.hooks.length > 0);

export const hasTodoHook = (settings, hookPath) => (settings.hooks?.[EVENT] ?? []).some(entry => entry?.hooks?.some(hook => hook?.command === `node "${hookPath}"`));

export const withTodoHook = (settings, hookPath) => ({ ...settings, hooks: { ...settings.hooks, [EVENT]: [...withoutOurs(settings.hooks?.[EVENT] ?? []), entryFor(hookPath)] } });

export function withoutTodoHook(settings) {
  const entries = settings.hooks?.[EVENT] ?? [];
  if (!entries.some(holdsOurs)) return settings;
  const { [EVENT]: _, ...otherHooks } = settings.hooks, kept = withoutOurs(entries), { hooks, ...rest } = settings;
  const nextHooks = kept.length ? { ...otherHooks, [EVENT]: kept } : otherHooks;
  return Object.keys(nextHooks).length ? { ...rest, hooks: nextHooks } : rest;
}
